import { createHash } from "node:crypto"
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
// A report can overtake our own write of the provider message ID. Past this
// age the message is treated as foreign, so providers stop redelivering it.
export const UNKNOWN_MESSAGE_RETRY_MS = 60 * 60_000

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
      readonly reason:
        | "invalid_signature"
        | "invalid_body"
        | "stale_request"
        | "unknown_message"
    }
  | {
      readonly ok: true
      readonly applied: boolean
      readonly fallbackEnqueued: boolean
    }

// Providers choose the format of their event IDs. One that the table cannot
// hold is stored as its digest, so the event still counts exactly once.
function storableEventId(eventId: string): string {
  if (/^[\x21-\x7e]{1,200}$/.test(eventId)) return eventId
  return `sha256:${createHash("sha256").update(eventId, "utf8").digest("hex")}`
}

// Thrown to roll back the event claim, so the redelivery is not a duplicate.
class UnknownMessageError extends Error {}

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
  const signedParsed = instantSchema.safeParse(verified.signedAt)
  if (
    !clinicParsed.success ||
    !occurredParsed.success ||
    !signedParsed.success
  ) {
    return { ok: false, reason: "invalid_signature" }
  }
  if (
    verified.eventId === "" ||
    verified.providerMessageId === "" ||
    verified.providerMessageId.includes("\0")
  ) {
    return { ok: false, reason: "invalid_body" }
  }
  if (verified.destination !== undefined) {
    const phoneParsed = mobileSchema.safeParse(verified.destination)
    if (!phoneParsed.success) {
      return { ok: true, applied: false, fallbackEnqueued: false }
    }
  }

  const clinicId = clinicParsed.data
  const nowMs = (deps.clock ?? (() => new Date()))().getTime()
  // An event cannot happen after it is received; a fast provider clock must
  // not date an opt-out into the future.
  const occurredAt = instantSchema.parse(
    new Date(Math.min(Date.parse(occurredParsed.data), nowMs)).toISOString(),
  )
  const isStop = verified.status === "stop"
  // Freshness limits replay of a captured request. The age of the event does
  // not matter: event IDs deduplicate it. A STOP is honoured at any age, and
  // replaying one cannot undo a newer opt-in.
  const maxSkewMs = deps.maxSkewMs ?? DEFAULT_MAX_CALLBACK_SKEW_MS
  if (!isStop && Math.abs(nowMs - Date.parse(signedParsed.data)) > maxSkewMs) {
    return { ok: false, reason: "stale_request" }
  }
  const provider = verified.provider ?? verified.channel

  const apply = async (
    scope: CallbackScope,
  ): Promise<CallbackProcessResult> => {
    const claimed = await callbackRepository.claimEvent(scope, {
      id: deps.newId(),
      provider,
      eventId: storableEventId(verified.eventId),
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
      const offerPhone = await callbackRepository.findOfferRecipient(
        scope,
        verified.providerMessageId,
      )
      if (offerPhone !== undefined) {
        const applied =
          isStop &&
          (verified.destination === undefined ||
            verified.destination === offerPhone)
        if (applied) {
          await optOut(
            scope,
            { phoneE164: offerPhone, at: occurredAt },
            { newId: deps.newId },
          )
        }
        return { ok: true, applied, fallbackEnqueued: false }
      }
      const mayStillArrive =
        nowMs - Date.parse(occurredAt) <= UNKNOWN_MESSAGE_RETRY_MS
      if (isStop || mayStillArrive) throw new UnknownMessageError()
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
  }

  try {
    return await deps.runInClinic(clinicId, apply)
  } catch (error) {
    if (error instanceof UnknownMessageError) {
      return { ok: false, reason: "unknown_message" }
    }
    throw error
  }
}
