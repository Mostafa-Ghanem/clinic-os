import { type Id, type Instant, instantSchema } from "@clinic-os/shared/base"
import { renderMessageTemplate } from "@clinic-os/shared/booking-settings"
import { cairoAppointmentTime } from "@clinic-os/shared/reminders"
import type { MessageChannels } from "./channels.ts"
import { type DispatchScope, dispatchRepository } from "./dispatch-repo.ts"

export interface DispatchDependencies {
  readonly runInClinic: <T>(
    clinicId: Id,
    fn: (scope: DispatchScope) => Promise<T>,
  ) => Promise<T>
  readonly channels: MessageChannels
  readonly now: () => Instant
  readonly newId: () => Id
}

export type DispatchOutcome =
  | "skipped"
  | "retired"
  | "sent"
  | "retry_scheduled"
  | "failed"
  | "failed_with_sms_fallback"

const RETRY_DELAYS_MS = [60_000, 5 * 60_000] as const

export async function dispatchMessage(
  clinicId: Id,
  outboundMessageId: Id,
  deps: DispatchDependencies,
): Promise<DispatchOutcome> {
  const claimNow = instantSchema.parse(deps.now())
  const claimed = await deps.runInClinic(clinicId, (scope) =>
    dispatchRepository.claimForDispatch(scope, outboundMessageId, claimNow),
  )
  if (claimed.kind === "skip") return "skipped"
  if (claimed.kind === "retired") return "retired"

  const { message } = claimed
  const display = cairoAppointmentTime(message.startsAt)
  const text = renderMessageTemplate(message.template, {
    clinicName: message.clinicName,
    cairoDate: display.cairoDate,
    cairoTime: display.cairoTime,
    bookingCode: message.bookingCode,
  })

  // Provider call always runs outside the DB transaction using a stable key.
  const result = await deps.channels[message.channel].send({
    idempotencyKey: message.idempotencyKey,
    destination: message.toE164,
    text,
  })

  const finishNow = instantSchema.parse(deps.now())
  if (result.kind === "accepted") {
    await deps.runInClinic(clinicId, (scope) =>
      dispatchRepository.markSent(
        scope,
        message.id,
        result.providerMessageId,
        finishNow,
      ),
    )
    return "sent"
  }

  if (result.kind === "retryable") {
    const delayMs = RETRY_DELAYS_MS[message.attempt]
    if (delayMs !== undefined) {
      const nextScheduledAt = new Date(
        Date.parse(finishNow) + delayMs,
      ).toISOString() as Instant
      await deps.runInClinic(clinicId, (scope) =>
        dispatchRepository.markRetryScheduled(
          scope,
          message.id,
          message.attempt + 1,
          result.code,
          nextScheduledAt,
          finishNow,
        ),
      )
      return "retry_scheduled"
    }
    const failureCode =
      result.code === "timeout" ? "ambiguous_timeout" : "exhausted_unavailable"
    await deps.runInClinic(clinicId, (scope) =>
      dispatchRepository.markFailed(scope, message.id, failureCode, finishNow),
    )
    return "failed"
  }

  const shouldFallback = message.channel === "chat" && message.smsFallback
  const createdFallback = await deps.runInClinic(clinicId, async (scope) => {
    const updated = await dispatchRepository.markFailed(
      scope,
      message.id,
      "rejected",
      finishNow,
    )
    if (!updated || !shouldFallback) return false
    return dispatchRepository.enqueueSmsFallback(
      scope,
      message,
      deps.newId(),
      finishNow,
    )
  })
  return createdFallback ? "failed_with_sms_fallback" : "failed"
}
