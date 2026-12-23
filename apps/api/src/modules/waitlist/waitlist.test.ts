import { createHash } from "node:crypto"
import type { Id } from "@clinic-os/shared/base"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"
import { registerAppointmentRoutes } from "../appointments/routes.ts"
import {
  createFakeDepositPort,
  FAKE_DEPOSIT_PROVIDER,
} from "../booking/deposits.ts"
import { createFakeSettlementService } from "../booking/settlement.ts"
import { processMessageCallback } from "../messaging/callbacks.ts"
import { createFakeChannels } from "../messaging/channels.ts"
import {
  A,
  at,
  B,
  config,
  createFixture,
  type Fixture,
  FUTURE_DATE,
  fid,
  inClinic,
  ORIGIN,
} from "../patient-links/fixture.ts"
import { createWaitlistDispatcher } from "./dispatcher.ts"
import { registerWaitlistRoutes } from "./routes.ts"

let fixture: Fixture
let nowMs = Date.now()
let depositRequestFails = false
const deposits = createFakeDepositPort({
  capability: { enabled: true, provider: "fake" },
})

const staff = `/v1/clinics/${A.clinic}`
const second = fid(0xa300)
const third = fid(0xa301)

beforeAll(async () => {
  fixture = await createFixture((app, db) => {
    registerWaitlistRoutes(app, {
      database: db.database,
      config,
      clock: () => new Date(nowMs),
      reserveDeposit: async (...args) => {
        await deposits.reserveDeposit(...args)
        // Fails after writing, so only a shared transaction can undo it.
        if (depositRequestFails) throw new Error("synthetic deposit failure")
      },
    })
    registerAppointmentRoutes(app, { database: db.database, config })
  })
  for (const [patientId, phone] of [
    [second, "+201000000001"],
    [third, "+201000000002"],
  ] as const) {
    await fixture.db.admin.query(
      `INSERT INTO patients (id,clinic_id,full_name,full_name_normalized,sex,phone_e164)
       VALUES ($1,$2,'مريض تجريبي','مريض تجريبي','unknown',$3)`,
      [patientId, A.clinic, phone],
    )
  }
})

beforeEach(async () => {
  nowMs = Date.now()
  depositRequestFails = false
  await fixture.db.admin.query("DELETE FROM booking_deposits")
  await fixture.db.admin.query(
    "UPDATE clinics SET deposit_piastres = 0, reminder_channel = 'chat', sms_fallback = false, published = false",
  )
  for (const table of [
    "sign_in_limits",
    "waitlist_offers",
    "waitlist_entries",
  ]) {
    await fixture.db.admin.query(`DELETE FROM ${table}`)
  }
  await fixture.db.admin.query(
    "DELETE FROM appointment_events WHERE appointment_id <> $1",
    [A.appointment],
  )
  await fixture.db.admin.query(
    "DELETE FROM outbound_messages WHERE clinic_id = $1",
    [A.clinic],
  )
  await fixture.db.admin.query(
    "DELETE FROM appointments WHERE clinic_id = $1 AND id <> $2",
    [A.clinic, A.appointment],
  )
  await fixture.db.admin.query(
    "UPDATE appointments SET status = 'booked' WHERE id = $1",
    [A.appointment],
  )
})

afterAll(async () => {
  await fixture?.db.close()
})

const entryBody = (patientId: Id) => ({
  patientId,
  providerId: A.provider,
  branchId: A.branch,
  serviceId: A.service,
  dateFrom: FUTURE_DATE,
  dateTo: FUTURE_DATE,
})

async function join(patientId: Id): Promise<string> {
  const res = await fixture.request(
    "secretary",
    `${staff}/waitlist`,
    entryBody(patientId),
  )
  expect(res.status).toBe(201)
  const { data } = (await res.json()) as { data: { id: string } }
  // Distinct queue positions without depending on clock resolution.
  nowMs += 1000
  return data.id
}

async function cancelAppointment(): Promise<void> {
  const res = await fixture.request(
    "secretary",
    `${staff}/appointments/${A.appointment}`,
    { action: "transition", status: "cancelled" },
    "PATCH",
  )
  expect(res.status).toBe(200)
  nowMs = Date.now() + 5000
}

async function offers() {
  const result = await fixture.db.admin.query<{
    entry_id: string
    status: string
    send_status: string
  }>(
    "SELECT entry_id, status, send_status FROM waitlist_offers ORDER BY created_at, id",
  )
  return result.rows
}

function dispatcher(
  channels = createFakeChannels(),
  reserveText: (slug: string) => Promise<boolean> = async () => true,
) {
  const tick = createWaitlistDispatcher({
    runInClinic: (clinicId, fn) =>
      inClinic(fixture.db, clinicId, (tx) => fn({ clinicId, orm: tx.orm })),
    channels,
    secret: config.secret,
    reserveText,
    publicOrigin: ORIGIN,
    now: () => new Date(nowMs).toISOString(),
  })
  return { channels, tick: () => tick(A.clinic) }
}

const linkIn = (text: string | undefined): string =>
  text?.split("#")[1] ?? "missing"

const respond = (token: string, action: "accept" | "decline") =>
  fixture.request(null, "/v1/public/waitlist/respond", { token, action })

describe("waiting list", () => {
  it("offers a cancelled slot to the first in line and books it once", async () => {
    const first = await join(second)
    await join(third)
    await cancelAppointment()
    expect(await offers()).toEqual([
      { entry_id: first, status: "pending", send_status: "pending" },
    ])

    const { channels, tick } = dispatcher()
    expect(await tick()).toEqual({ sent: 1 })
    expect(await tick()).toEqual({ sent: 0 })
    const [message] = channels.chat.accepted
    expect(message?.destination).toBe("+201000000001")
    const token = linkIn(message?.text)

    const view = await fixture.request(null, "/v1/public/waitlist/view", {
      token,
    })
    expect(view.status).toBe(200)
    const accepted = await respond(token, "accept")
    expect(accepted.status).toBe(200)
    expect((await respond(token, "accept")).status).toBe(400)

    const booked = await fixture.db.admin.query(
      "SELECT 1 FROM appointments WHERE clinic_id = $1 AND patient_id = $2 AND starts_at = $3",
      [A.clinic, second, at("09:00")],
    )
    expect(booked.rows).toHaveLength(1)

    const list = await fixture.request("secretary", `${staff}/waitlist`)
    const { data } = (await list.json()) as {
      data: { id: string; status: string }[]
    }
    expect(data.map((row) => row.status)).toEqual(["booked", "waiting"])
  })

  it("refuses to double book when the slot was taken first", async () => {
    await join(second)
    await cancelAppointment()
    const { channels, tick } = dispatcher()
    await tick()
    const token = linkIn(channels.chat.accepted[0]?.text)
    await fixture.db.admin.query(
      "UPDATE appointments SET status = 'booked' WHERE id = $1",
      [A.appointment],
    )

    expect((await respond(token, "accept")).status).toBe(409)
    expect((await offers())[0]?.status).toBe("unavailable")
    const count = await fixture.db.admin.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM appointments WHERE clinic_id = $1",
      [A.clinic],
    )
    expect(count.rows[0]?.n).toBe(1)
  })

  it("moves to the next person on decline and on expiry", async () => {
    const first = await join(second)
    const next = await join(third)
    await cancelAppointment()
    const { channels, tick } = dispatcher()
    await tick()
    const token = linkIn(channels.chat.accepted[0]?.text)
    expect((await respond(token, "decline")).status).toBe(200)
    expect(await offers()).toMatchObject([
      { entry_id: first, status: "declined" },
      { entry_id: next, status: "pending" },
    ])

    nowMs += 3 * 60 * 60_000
    await tick()
    // Both have passed on this slot, so nobody is asked again.
    expect((await offers()).map((row) => row.status)).toEqual([
      "declined",
      "expired",
    ])
    expect((await respond(token, "accept")).status).toBe(400)
  })

  it("rejects an expired link and passes the slot on", async () => {
    await join(second)
    const next = await join(third)
    await cancelAppointment()
    const { channels, tick } = dispatcher()
    await tick()
    nowMs += 3 * 60 * 60_000
    const token = linkIn(channels.chat.accepted[0]?.text)
    expect((await respond(token, "accept")).status).toBe(409)
    expect(await offers()).toMatchObject([
      { status: "expired" },
      { entry_id: next, status: "pending" },
    ])
  })

  it("retries a timeout with one message and skips a rejected number", async () => {
    await join(second)
    const next = await join(third)
    await cancelAppointment()
    const channels = createFakeChannels()
    const { tick } = dispatcher(channels)
    channels.chat.failNext("timeout_after_acceptance")
    await tick()
    nowMs += 2 * 60_000
    await tick()
    expect(channels.chat.accepted).toHaveLength(1)
    expect((await offers())[0]?.send_status).toBe("sent")

    await fixture.db.admin.query("DELETE FROM waitlist_offers")
    await fixture.db.admin.query(
      "UPDATE waitlist_entries SET status = 'waiting'",
    )
    await fixture.db.admin.query(
      "UPDATE appointments SET status = 'booked' WHERE id = $1",
      [A.appointment],
    )
    await cancelAppointment()
    channels.chat.failNext("rejected")
    await dispatcher(channels).tick()
    expect(await offers()).toMatchObject([
      { status: "withdrawn", send_status: "failed" },
      { entry_id: next, status: "pending" },
    ])
  })

  it("never offers to someone who opted out of messages", async () => {
    await join(second)
    await fixture.db.admin.query(
      `INSERT INTO reminder_preferences (id,clinic_id,phone_e164,opted_in,stopped_at)
       VALUES ($1,$2,'+201000000001',false,now())`,
      [fid(0xa400), A.clinic],
    )
    await cancelAppointment()
    expect(await offers()).toEqual([])

    // Opting out after the offer exists still stops the message.
    await fixture.db.admin.query("DELETE FROM reminder_preferences")
    await fixture.db.admin.query(
      "UPDATE appointments SET status = 'booked' WHERE id = $1",
      [A.appointment],
    )
    await cancelAppointment()
    await fixture.db.admin.query(
      `INSERT INTO reminder_preferences (id,clinic_id,phone_e164,opted_in,stopped_at)
       VALUES ($1,$2,'+201000000001',false,now())`,
      [fid(0xa401), A.clinic],
    )
    expect(await dispatcher().tick()).toEqual({ sent: 0 })
    await fixture.db.admin.query("DELETE FROM reminder_preferences")
  })

  it("passes a pending offer on when staff remove the entry", async () => {
    const first = await join(second)
    const next = await join(third)
    await cancelAppointment()
    const res = await fixture.request(
      "secretary",
      `${staff}/waitlist/${first}/cancel`,
      {},
    )
    expect(res.status).toBe(204)
    expect(await offers()).toMatchObject([
      { status: "withdrawn" },
      { entry_id: next, status: "pending" },
    ])
  })

  const requireDeposit = () =>
    fixture.db.admin.query(
      "UPDATE clinics SET deposit_piastres = 5000, booking_mode = 'instant' WHERE id = $1",
      [A.clinic],
    )

  async function offeredToken(): Promise<string> {
    await join(second)
    await cancelAppointment()
    const { channels, tick } = dispatcher()
    await tick()
    return linkIn(channels.chat.accepted[0]?.text)
  }

  const depositRows = async () =>
    (
      await fixture.db.admin.query<{
        status: string
        amount_piastres: number
        appointment_status: string
      }>(
        `SELECT d.status, d.amount_piastres, a.status AS appointment_status
         FROM booking_deposits d
         JOIN appointments a ON a.clinic_id = d.clinic_id AND a.id = d.appointment_id`,
      )
    ).rows

  // Every fixture clinic is unpublished, so this also covers that case.
  it("requests the clinic's deposit when an offer is accepted", async () => {
    await requireDeposit()
    const token = await offeredToken()
    const accepted = await respond(token, "accept")
    expect(accepted.status).toBe(200)
    expect(await accepted.json()).toMatchObject({
      data: { status: "booked", depositStatus: "pending" },
    })
    expect(await depositRows()).toEqual([
      {
        status: "pending",
        amount_piastres: 5000,
        appointment_status: "booked",
      },
    ])
    expect((await respond(token, "accept")).status).toBe(400)
    expect(await depositRows()).toHaveLength(1)
  })

  it("books nothing when the deposit request fails", async () => {
    await requireDeposit()
    const token = await offeredToken()
    depositRequestFails = true
    expect((await respond(token, "accept")).status).toBe(500)
    expect(await depositRows()).toEqual([])
    const booked = await fixture.db.admin.query(
      "SELECT 1 FROM appointments WHERE patient_id = $1",
      [second],
    )
    expect(booked.rows).toHaveLength(0)
    expect((await offers())[0]?.status).toBe("pending")

    depositRequestFails = false
    expect((await respond(token, "accept")).status).toBe(200)
  })

  // The payment event names the deposit by the reference the provider was given.
  async function settle(outcome: "paid" | "failed") {
    const { rows } = await fixture.db.admin.query<{ reference: string }>(
      "SELECT provider_reference AS reference FROM booking_deposits",
    )
    return createFakeSettlementService({ clock: () => new Date(nowMs) })(
      fixture.db.database,
      {
        verified: true,
        merchantClinicId: A.clinic,
        provider: FAKE_DEPOSIT_PROVIDER,
        providerReference: rows[0]?.reference ?? "missing",
        amountPiastres: 5000,
        currency: "EGP",
        outcome,
      },
    )
  }

  it("confirms the booking and records one payment when its deposit is paid", async () => {
    await requireDeposit()
    const token = await offeredToken()
    expect((await respond(token, "accept")).status).toBe(200)

    expect(await settle("paid")).toMatchObject({
      outcome: "settled",
      appointmentStatus: "confirmed",
      needsReview: false,
    })
    // The provider may report the same payment again.
    expect(await settle("paid")).toMatchObject({ outcome: "duplicate" })
    expect(await depositRows()).toEqual([
      {
        status: "paid",
        amount_piastres: 5000,
        appointment_status: "confirmed",
      },
    ])
    const payments = await fixture.db.admin.query(
      "SELECT patient_id, branch_id, amount_piastres, method FROM payments WHERE clinic_id = $1",
      [A.clinic],
    )
    expect(payments.rows).toEqual([
      {
        patient_id: second,
        branch_id: A.branch,
        amount_piastres: 5000,
        method: "card",
      },
    ])
  })

  it("cancels the booking and offers the time on when its deposit fails", async () => {
    await requireDeposit()
    const token = await offeredToken()
    const next = await join(third)
    expect((await respond(token, "accept")).status).toBe(200)

    expect(await settle("failed")).toMatchObject({
      outcome: "failed",
      appointmentStatus: "cancelled",
    })
    expect(await depositRows()).toEqual([
      {
        status: "failed",
        amount_piastres: 5000,
        appointment_status: "cancelled",
      },
    ])
    expect(await offers()).toMatchObject([
      { status: "accepted" },
      { entry_id: next, status: "pending" },
    ])
  })

  it("holds a text while a ceiling is full, without spending an attempt", async () => {
    await fixture.db.admin.query("UPDATE clinics SET reminder_channel = 'sms'")
    await join(second)
    await cancelAppointment()
    const channels = createFakeChannels()
    const full = dispatcher(channels, async () => false)
    expect(await full.tick()).toEqual({ sent: 0 })
    expect(channels.sms.accepted).toHaveLength(0)
    expect((await offers())[0]).toMatchObject({
      status: "pending",
      send_status: "pending",
    })
    const attempts = await fixture.db.admin.query<{ n: number }>(
      "SELECT send_attempts::int AS n FROM waitlist_offers",
    )
    expect(attempts.rows[0]?.n).toBe(0)

    nowMs += 11 * 60_000
    const slugs: string[] = []
    const open = dispatcher(channels, async (slug) => {
      slugs.push(slug)
      return true
    })
    expect(await open.tick()).toEqual({ sent: 1 })
    expect(slugs).toEqual([`engagement-${0xa000}`])
    expect(channels.sms.accepted).toHaveLength(1)
  })

  it("applies the ceiling to the text that replaces a rejected chat message", async () => {
    await fixture.db.admin.query("UPDATE clinics SET sms_fallback = true")
    await join(second)
    await cancelAppointment()
    const channels = createFakeChannels()
    channels.chat.failNext("rejected")
    await dispatcher(channels, async () => false).tick()
    expect(channels.sms.accepted).toHaveLength(0)
    expect((await offers())[0]).toMatchObject({ status: "pending" })
  })

  it("honours a STOP reply to an offer text", async () => {
    await join(second)
    await cancelAppointment()
    const { channels, tick } = dispatcher()
    await tick()
    const sent = await fixture.db.admin.query<{ provider_msg_id: string }>(
      "SELECT provider_msg_id FROM waitlist_offers",
    )
    expect(channels.chat.accepted).toHaveLength(1)
    const report = (status: "delivered" | "stop", eventId: string) =>
      processMessageCallback("{}", "synthetic", {
        runInClinic: (clinicId, fn) =>
          inClinic(fixture.db, clinicId, (tx) => fn({ clinicId, orm: tx.orm })),
        verifier: {
          verify: () => ({
            clinicId: A.clinic,
            eventId,
            providerMessageId: sent.rows[0]?.provider_msg_id ?? "",
            channel: "chat",
            occurredAt: new Date(nowMs).toISOString(),
            signedAt: new Date(nowMs).toISOString(),
            status,
          }),
        },
        newId: () => fid(eventId === "stop" ? 0xa500 : 0xa501),
        clock: () => new Date(nowMs),
      })

    expect(await report("delivered", "delivered")).toMatchObject({
      ok: true,
      applied: false,
    })
    expect(await report("stop", "stop")).toMatchObject({
      ok: true,
      applied: true,
    })
    const stopped = await fixture.db.admin.query(
      "SELECT 1 FROM reminder_preferences WHERE phone_e164 = '+201000000001' AND stopped_at IS NOT NULL",
    )
    expect(stopped.rows).toHaveLength(1)
    await fixture.db.admin.query("DELETE FROM reminder_preferences")
    await fixture.db.admin.query("DELETE FROM callback_events")
  })

  it("enforces permissions, validation and clinic isolation", async () => {
    const entryId = await join(second)
    await cancelAppointment()
    const { channels, tick } = dispatcher()
    await tick()
    const token = linkIn(channels.chat.accepted[0]?.text)

    expect(
      (await fixture.request("doctor", `${staff}/waitlist`, entryBody(third)))
        .status,
    ).toBe(403)
    expect(
      (await fixture.request("accountant", `${staff}/waitlist`)).status,
    ).toBe(403)
    expect((await fixture.request("ownerB", `${staff}/waitlist`)).status).toBe(
      403,
    )
    expect(
      (
        await fixture.request("secretary", `${staff}/waitlist`, {
          ...entryBody(third),
          providerId: B.provider,
        })
      ).status,
    ).toBe(404)
    expect(
      (
        await fixture.request("secretary", `${staff}/waitlist`, {
          ...entryBody(third),
          patientId: B.patient,
        })
      ).status,
    ).toBe(404)
    // The same patient cannot queue twice for one doctor and branch.
    expect(
      (
        await fixture.request(
          "secretary",
          `${staff}/waitlist`,
          entryBody(second),
        )
      ).status,
    ).toBe(409)

    const own = `/v1/clinics/${B.clinic}/waitlist`
    const listB = await fixture.request("ownerB", own)
    expect(((await listB.json()) as { total: number }).total).toBe(0)
    expect(
      (await fixture.request("ownerB", `${own}/${entryId}/cancel`, {})).status,
    ).toBe(404)

    const [, offerId, mac] = token.split(".")
    expect(
      (await respond(`${B.clinic}.${offerId}.${mac}`, "accept")).status,
    ).toBe(400)
    const forged = createHash("sha256").update("x").digest("base64url")
    expect(
      (await respond(`${A.clinic}.${offerId}.${forged}`, "accept")).status,
    ).toBe(400)
  })
})
