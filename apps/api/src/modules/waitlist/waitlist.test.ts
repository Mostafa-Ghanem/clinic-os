import { createHash } from "node:crypto"
import type { Id } from "@clinic-os/shared/base"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"
import { registerAppointmentRoutes } from "../appointments/routes.ts"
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

const staff = `/v1/clinics/${A.clinic}`
const second = fid(0xa300)
const third = fid(0xa301)

beforeAll(async () => {
  fixture = await createFixture((app, db) => {
    registerWaitlistRoutes(app, {
      database: db.database,
      config,
      clock: () => new Date(nowMs),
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

function dispatcher(channels = createFakeChannels()) {
  const tick = createWaitlistDispatcher({
    runInClinic: (clinicId, fn) =>
      inClinic(fixture.db, clinicId, (tx) => fn({ clinicId, orm: tx.orm })),
    channels,
    secret: config.secret,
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
