import { afterAll, beforeAll, describe, expect, it } from "vitest"
import {
  createSecurityWorld,
  type SecurityWorld,
  slotAt,
  worldId,
} from "../../../test/security-world.ts"

const MINUTE = 60_000

describe("late and early provider callbacks", () => {
  let world: SecurityWorld
  let sequence = 5000

  const seedMessage = async (index: number, providerMsgId: string | null) => {
    const phone = `+20101111${String(index).padStart(4, "0")}`
    const booked = await world.book(phone, slotAt(index), `203.0.113.${index}`)
    expect(booked.status).toBe(201)
    const id = worldId(sequence++)
    await world.query(
      `INSERT INTO outbound_messages
         (id, clinic_id, appointment_id, kind, channel, to_e164, status,
          provider_msg_id, idempotency_key, scheduled_at, sent_at)
       SELECT $1, clinic_id, id, 'reminder_24h', 'sms', $2, 'sent', $3, $4, now(), now()
       FROM appointments WHERE booking_code = $5`,
      [id, phone, providerMsgId, `synthetic:${id}`, booked.data.bookingCode],
    )
    return { id, phone }
  }

  const send = (
    event: Record<string, unknown>,
    options: { readonly signedAt?: string } = {},
  ) => {
    const raw = JSON.stringify({
      sender: world.clinicA.clinic,
      channel: "sms",
      signedAt: options.signedAt ?? world.clock().toISOString(),
      ...event,
    })
    return world.call("POST", "/v1/callbacks/messages", {
      body: raw,
      headers: { "x-callback-signature": world.verifier.sign(raw) },
    })
  }

  const ago = (minutes: number) =>
    new Date(world.clock().getTime() - minutes * MINUTE).toISOString()

  const optedIn = async (phone: string) => {
    const { rows } = await world.query<{ opted_in: boolean }>(
      "SELECT opted_in FROM reminder_preferences WHERE phone_e164 = $1",
      [phone],
    )
    return rows[0]?.opted_in
  }

  const statusOf = async (id: string) => {
    const { rows } = await world.query<{ status: string }>(
      "SELECT status FROM outbound_messages WHERE id = $1",
      [id],
    )
    return rows[0]?.status
  }

  beforeAll(async () => {
    world = await createSecurityWorld()
  })
  afterAll(async () => world?.close())

  it("applies a STOP that happened long before it was delivered", async () => {
    const message = await seedMessage(1, "late-stop")
    await world.query(
      "UPDATE reminder_preferences SET updated_at = now() - interval '2 days' WHERE phone_e164 = $1",
      [message.phone],
    )
    expect(await optedIn(message.phone)).toBe(true)
    const event = {
      eventId: "late-stop-1",
      providerMessageId: "late-stop",
      occurredAt: ago(26 * 60),
      status: "stop",
    }
    // Even the request itself may be old: a provider can replay its queue.
    const response = await send(event, { signedAt: ago(25 * 60) })
    expect(response.status).toBe(200)
    expect(await optedIn(message.phone)).toBe(false)
  })

  it("applies a late delivery report but refuses an old captured request", async () => {
    const message = await seedMessage(2, "late-report")
    const event = {
      eventId: "late-report-1",
      providerMessageId: "late-report",
      occurredAt: ago(90),
      status: "delivered",
    }
    expect((await send(event, { signedAt: ago(30) })).status).toBe(401)
    expect(await statusOf(message.id)).toBe("sent")
    expect((await send(event)).status).toBe(200)
    expect(await statusOf(message.id)).toBe("delivered")
  })

  it("asks for redelivery when the message is not stored yet, then applies it", async () => {
    const message = await seedMessage(3, null)
    const event = {
      eventId: "early-1",
      providerMessageId: "early-report",
      occurredAt: ago(0),
      status: "delivered",
    }
    const early = await send(event)
    expect(early.status).toBe(503)
    expect(early.headers.get("retry-after")).toBe("30")
    const claimed = await world.query(
      "SELECT 1 FROM callback_events WHERE event_id = 'early-1'",
    )
    expect(claimed.rows).toHaveLength(0)

    await world.query(
      "UPDATE outbound_messages SET provider_msg_id = 'early-report' WHERE id = $1",
      [message.id],
    )
    expect((await send(event)).status).toBe(200)
    expect(await statusOf(message.id)).toBe("delivered")
  })

  it("applies a STOP that answers a booking-code text", async () => {
    const phone = "+201011112222"
    const booked = await world.book(phone, slotAt(12), "203.0.113.90")
    expect(booked.status).toBe(201)
    expect(await optedIn(phone)).toBe(true)
    const reply = {
      eventId: "code-stop-1",
      // The world's sender numbers its texts; this is the code just sent.
      providerMessageId: `code-${world.sms.length}`,
      occurredAt: world.clock().toISOString(),
      status: "stop",
    }
    expect((await send(reply)).status).toBe(200)
    expect(await optedIn(phone)).toBe(false)
    // The provider may repeat it; the answer stays final.
    expect((await send(reply)).status).toBe(200)
    expect(await optedIn(phone)).toBe(false)
  })

  it("accepts a delivery report for a booking-code text", async () => {
    const phone = "+201011113333"
    expect((await world.requestCode(phone, "203.0.113.91")).status).toBe(200)
    const response = await send({
      eventId: "code-report-1",
      providerMessageId: `code-${world.sms.length}`,
      occurredAt: world.clock().toISOString(),
      status: "delivered",
    })
    expect(response.status).toBe(200)
    const { rows } = await world.query<{ status: string }>(
      "SELECT status FROM outbound_messages WHERE kind = 'phone_otp' AND to_e164 = $1",
      [phone],
    )
    expect(rows).toEqual([{ status: "delivered" }])
  })

  it("accepts event IDs the table cannot hold and still applies each once", async () => {
    const message = await seedMessage(4, "long-id")
    const event = (eventId: string, status = "delivered") => ({
      eventId,
      providerMessageId: "long-id",
      occurredAt: ago(0),
      status,
    })
    const long = "e".repeat(201)
    expect((await send(event(long))).status).toBe(200)
    expect(await statusOf(message.id)).toBe("delivered")
    expect((await send(event(long))).status).toBe(200)
    // IDs that differ only past the limit stay separate events.
    expect((await send(event(`${long}x`, "stop"))).status).toBe(200)
    expect(await optedIn(message.phone)).toBe(false)
    expect((await send(event("nul\u0000id"))).status).toBe(200)
    const { rows } = await world.query<{ event_id: string }>(
      "SELECT event_id FROM callback_events WHERE event_id LIKE 'sha256:%'",
    )
    expect(rows).toHaveLength(3)
  })

  it("refuses a message ID that no database text can hold", async () => {
    const response = await send({
      eventId: "nul-message",
      providerMessageId: "nul\u0000message",
      occurredAt: ago(0),
      status: "delivered",
    })
    expect(response.status).toBe(400)
  })

  it("stops asking for redelivery of old unknown reports, but never drops a STOP", async () => {
    const unknown = { providerMessageId: "never-stored", occurredAt: ago(120) }
    const report = await send({
      ...unknown,
      eventId: "unknown-1",
      status: "delivered",
    })
    expect(report.status).toBe(200)
    const stop = await send({
      ...unknown,
      eventId: "unknown-2",
      status: "stop",
    })
    expect(stop.status).toBe(503)
  })
})
