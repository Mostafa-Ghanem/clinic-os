import {
  type Id,
  idSchema,
  instantSchema,
  mobileSchema,
} from "@clinic-os/shared/base"
import { type CallbackScope, callbackRepository } from "./callback-repo.ts"
import type { Channel, VerifiedCallback } from "./channels.ts"
import { optOut } from "./preferences.ts"

export const MAX_CALLBACK_BYTES = 16 * 1024
export const DEFAULT_MAX_CALLBACK_SKEW_MS = 5 * 60_000

export interface DeliveryCallback extends Omit<VerifiedCallback, "status"> {
  readonly status: "delivered" | "read" | "failed" | "stop"
  readonly channel: Channel
  readonly provider?: string
  readonly destination?: string
}

export interface DeliveryCallbackVerifier {
  verify(raw: string, signature: string): DeliveryCallback | undefined
}

export interface CallbackDependencies {
  readonly runInClinic: <T>(
    clinicId: Id,
    fn: (scope: CallbackScope) => Promise<T>,
  ) => Promise<T>
  readonly verifier: DeliveryCallbackVerifier
  readonly newId: () => Id
  readonly clock?: () => Date
  readonly maxSkewMs?: number
}

export type CallbackProcessResult =
  | {
      readonly ok: false
      readonly reason: "invalid_signature" | "invalid_body" | "stale_event"
    }
  | {
      readonly ok: true
      readonly applied: boolean
      readonly fallbackEnqueued: boolean
    }

export async function processMessageCallback(
  rawBody: string,
  signature: string,
  deps: CallbackDependencies,
): Promise<CallbackProcessResult> {
  if (
    rawBody.length === 0 ||
    Buffer.byteLength(rawBody, "utf8") > MAX_CALLBACK_BYTES
  ) {
    return { ok: false, reason: "invalid_body" }
  }

  // Verify signature over the exact raw body before any parsing or DB access.
  const verified = deps.verifier.verify(rawBody, signature)
  if (verified === undefined) {
    return { ok: false, reason: "invalid_signature" }
  }

  const clinicParsed = idSchema.safeParse(verified.clinicId)
  const occurredParsed = instantSchema.safeParse(verified.occurredAt)
  if (!clinicParsed.success || !occurredParsed.success) {
    return { ok: false, reason: "invalid_signature" }
  }
  if (verified.destination !== undefined) {
    const phoneParsed = mobileSchema.safeParse(verified.destination)
    if (!phoneParsed.success) {
      return { ok: true, applied: false, fallbackEnqueued: false }
    }
  }

  const clinicId = clinicParsed.data
  const occurredAt = occurredParsed.data
  const clock = deps.clock ?? (() => new Date())
  const maxSkewMs = deps.maxSkewMs ?? DEFAULT_MAX_CALLBACK_SKEW_MS
  if (Math.abs(clock().getTime() - Date.parse(occurredAt)) > maxSkewMs) {
    return { ok: false, reason: "stale_event" }
  }
  const provider = verified.provider ?? verified.channel

  return deps.runInClinic(clinicId, async (scope) => {
    const claimed = await callbackRepository.claimEvent(scope, {
      id: deps.newId(),
      provider,
      eventId: verified.eventId,
      occurredAt,
    })
    if (!claimed) {
      return { ok: true, applied: false, fallbackEnqueued: false }
    }
    const message = await callbackRepository.findByProviderMessageId(
      scope,
      verified.providerMessageId,
      verified.channel,
    )
    if (message === undefined) {
      return { ok: true, applied: false, fallbackEnqueued: false }
    }
    if (
      verified.destination !== undefined &&
      verified.destination !== message.toE164
    ) {
      return { ok: true, applied: false, fallbackEnqueued: false }
    }

    if (verified.status === "stop") {
      await optOut(
        scope,
        { phoneE164: message.toE164, at: occurredAt },
        { newId: deps.newId },
      )
      return { ok: true, applied: true, fallbackEnqueued: false }
    }

    if (verified.status === "delivered" || verified.status === "read") {
      const applied = await callbackRepository.advanceStatus(
        scope,
        message.id,
        verified.status,
        occurredAt,
      )
      return { ok: true, applied, fallbackEnqueued: false }
    }

    const applied = await callbackRepository.advanceStatus(
      scope,
      message.id,
      "failed",
      occurredAt,
    )
    const fallbackEnqueued = applied
      ? await callbackRepository.enqueueSmsFallback(
          scope,
          message,
          deps.newId(),
          occurredAt,
        )
      : false
    return { ok: true, applied, fallbackEnqueued }
  })
}
