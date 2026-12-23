import { createHmac, timingSafeEqual } from "node:crypto"

export type Channel = "chat" | "sms"
export type SendResult =
  | { readonly kind: "accepted"; readonly providerMessageId: string }
  | { readonly kind: "retryable"; readonly code: "timeout" | "unavailable" }
  | { readonly kind: "permanent"; readonly code: "rejected" }

export interface SendRequest {
  readonly idempotencyKey: string
  readonly destination: string
  readonly text: string
}

export interface SendAdapter {
  // Set only by fakes that reach no phone. Anything else counts as live.
  readonly synthetic?: true
  send(request: SendRequest): Promise<SendResult>
}

export interface MessageChannels {
  readonly chat: SendAdapter
  readonly sms: SendAdapter
}

export interface VerifiedCallback {
  readonly clinicId: string
  readonly eventId: string
  readonly providerMessageId: string
  readonly channel: Channel
  readonly occurredAt: string
  // When the provider signed this request. It must be covered by the signature
  // and renewed on every redelivery; occurredAt stays the time of the event.
  readonly signedAt: string
  readonly status: "delivered" | "failed" | "stop"
}

export interface CallbackVerifier {
  verify(raw: string, signature: string): VerifiedCallback | undefined
}

interface FakeCallback extends Omit<VerifiedCallback, "clinicId"> {
  readonly sender: string
}

export interface FakeChannel extends SendAdapter {
  readonly accepted: readonly SendRequest[]
  failNext(kind: "timeout_after_acceptance" | "unavailable" | "rejected"): void
}

// Test-only, process-local fake. Neither requests nor callback payloads are logged.
// A server keeps its database across restarts, so it passes a prefix that makes
// message IDs unique, as a real provider's are.
export function createFakeChannel(
  channel: Channel,
  idPrefix = "",
): FakeChannel {
  const accepted: SendRequest[] = []
  const keys = new Map<string, string>()
  let nextFailure:
    | "timeout_after_acceptance"
    | "unavailable"
    | "rejected"
    | undefined
  return {
    synthetic: true,
    accepted,
    failNext(kind) {
      nextFailure = kind
    },
    async send(request) {
      const previous = keys.get(request.idempotencyKey)
      if (previous !== undefined) {
        return { kind: "accepted", providerMessageId: previous }
      }
      const failure = nextFailure
      nextFailure = undefined
      if (failure === "unavailable")
        return { kind: "retryable", code: "unavailable" }
      if (failure === "rejected") return { kind: "permanent", code: "rejected" }
      const providerMessageId = `${idPrefix}${channel}-${accepted.length + 1}`
      keys.set(request.idempotencyKey, providerMessageId)
      accepted.push({ ...request })
      if (failure === "timeout_after_acceptance") {
        return { kind: "retryable", code: "timeout" }
      }
      return { kind: "accepted", providerMessageId }
    },
  }
}

export function createFakeChannels(idPrefix = ""): MessageChannels & {
  readonly chat: FakeChannel
  readonly sms: FakeChannel
} {
  return {
    chat: createFakeChannel("chat", idPrefix),
    sms: createFakeChannel("sms", idPrefix),
  }
}

export function createFakeCallbackVerifier(
  secret: string,
  senderClinics: ReadonlyMap<string, string>,
): CallbackVerifier & { sign(raw: string): string } {
  const sign = (raw: string): string =>
    createHmac("sha256", secret).update(raw).digest("hex")
  return {
    sign,
    verify(raw, signature) {
      if (!/^[0-9a-f]{64}$/.test(signature)) return undefined
      const actual = Buffer.from(signature, "hex")
      const expected = Buffer.from(sign(raw), "hex")
      if (!timingSafeEqual(actual, expected)) return undefined
      let event: FakeCallback
      try {
        event = JSON.parse(raw) as FakeCallback
      } catch {
        return undefined
      }
      if (
        typeof event !== "object" ||
        event === null ||
        typeof event.sender !== "string" ||
        typeof event.eventId !== "string" ||
        !event.eventId ||
        typeof event.providerMessageId !== "string" ||
        !event.providerMessageId ||
        (event.channel !== "chat" && event.channel !== "sms") ||
        typeof event.occurredAt !== "string" ||
        Number.isNaN(Date.parse(event.occurredAt)) ||
        typeof event.signedAt !== "string" ||
        Number.isNaN(Date.parse(event.signedAt)) ||
        !["delivered", "failed", "stop"].includes(event.status)
      )
        return undefined
      const clinicId = senderClinics.get(event.sender)
      if (clinicId === undefined) return undefined
      return {
        clinicId,
        eventId: event.eventId,
        providerMessageId: event.providerMessageId,
        channel: event.channel,
        occurredAt: event.occurredAt,
        signedAt: event.signedAt,
        status: event.status,
      }
    },
  }
}
