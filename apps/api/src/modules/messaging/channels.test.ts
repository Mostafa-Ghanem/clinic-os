import { describe, expect, it } from "vitest"
import { createFakeCallbackVerifier, createFakeChannels } from "./channels.ts"

const request = {
  idempotencyKey: "appointment-1:reminder-24h",
  destination: "+201000000000",
  text: "موعد تجريبي",
}

describe("fake messaging ports", () => {
  it("deduplicates a key per channel and keeps channels independent", async () => {
    const channels = createFakeChannels()
    const first = await channels.chat.send(request)
    expect(await channels.chat.send(request)).toEqual(first)
    expect(channels.chat.accepted).toHaveLength(1)
    expect(await channels.sms.send(request)).toEqual({
      kind: "accepted",
      providerMessageId: "sms-1",
    })
    expect(channels.sms.accepted).toHaveLength(1)
  })

  it("recovers the accepted ID after an ambiguous timeout", async () => {
    const channel = createFakeChannels().chat
    channel.failNext("timeout_after_acceptance")
    expect(await channel.send(request)).toEqual({
      kind: "retryable",
      code: "timeout",
    })
    expect(await channel.send(request)).toEqual({
      kind: "accepted",
      providerMessageId: "chat-1",
    })
    expect(channel.accepted).toHaveLength(1)
  })

  it("numbers texts apart after a restart when given a prefix", async () => {
    const request = {
      idempotencyKey: "synthetic-restart",
      destination: "+201000000001",
      text: "synthetic",
    }
    expect([
      await createFakeChannels("run-1-").sms.send(request),
      await createFakeChannels("run-2-").sms.send(request),
    ]).toEqual([
      { kind: "accepted", providerMessageId: "run-1-sms-1" },
      { kind: "accepted", providerMessageId: "run-2-sms-1" },
    ])
  })

  it("returns safe failure codes without recording failed sends", async () => {
    const channel = createFakeChannels().chat
    channel.failNext("unavailable")
    expect(await channel.send(request)).toEqual({
      kind: "retryable",
      code: "unavailable",
    })
    channel.failNext("rejected")
    expect(await channel.send(request)).toEqual({
      kind: "permanent",
      code: "rejected",
    })
    expect(channel.accepted).toHaveLength(0)
  })
})

describe("fake callback verifier", () => {
  const verifier = createFakeCallbackVerifier(
    "synthetic-secret",
    new Map([["sender-a", "clinic-a"]]),
  )
  const raw = JSON.stringify({
    sender: "sender-a",
    clinicId: "untrusted-clinic",
    eventId: "event-1",
    providerMessageId: "chat-1",
    channel: "chat",
    occurredAt: "2026-01-07T07:00:00.000Z",
    signedAt: "2026-01-07T09:00:00.000Z",
    status: "stop",
  })

  it("maps only an authenticated sender", () => {
    expect(verifier.verify(raw, verifier.sign(raw))).toEqual({
      clinicId: "clinic-a",
      eventId: "event-1",
      providerMessageId: "chat-1",
      channel: "chat",
      occurredAt: "2026-01-07T07:00:00.000Z",
      signedAt: "2026-01-07T09:00:00.000Z",
      status: "stop",
    })
  })

  it("rejects unknown senders, tampering and malformed signatures", () => {
    const unknown = raw.replace("sender-a", "sender-b")
    expect(verifier.verify(unknown, verifier.sign(unknown))).toBeUndefined()
    expect(
      verifier.verify(raw, verifier.sign(raw).replace(/^./, "f")),
    ).toBeUndefined()
    expect(verifier.verify(raw, "bad-signature")).toBeUndefined()
  })
})
