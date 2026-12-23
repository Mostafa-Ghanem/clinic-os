import type { Database } from "@clinic-os/db/db"
import type { Id } from "@clinic-os/shared/base"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"
import { withTenant } from "../../lib/tenancy.ts"
import { createAppointmentsService } from "../appointments/service.ts"
import { createFakeChannels } from "../messaging/channels.ts"
import {
  A,
  at,
  config,
  createFixture,
  type Fixture,
  FUTURE_DATE,
  fid,
} from "../patient-links/fixture.ts"
import { createWaitlistDispatcher } from "./dispatcher.ts"
import { createWaitlistService } from "./service.ts"
import { waitlistToken } from "./token.ts"

// Needs two real connections, so it runs on PostgreSQL only (CI).
const isPostgresMode = process.env.CLINIC_DB_MODE === "postgres"

let fixture: Fixture

const longService = fid(0xa900)
const second = fid(0xa901)
const third = fid(0xa902)
const lateAppointment = fid(0xa903)

const appointments = createAppointmentsService()
const waitlist = createWaitlistService({ secret: config.secret })

const secretary = <T>(
  database: Database,
  run: Parameters<typeof withTenant<T>>[3],
) => withTenant(database, A.clinic, fixture.users.secretary, run)

const cancel = (database: Database, appointmentId: Id) =>
  secretary(database, (scope) =>
    appointments.patch(scope, appointmentId, {
      action: "transition",
      status: "cancelled",
    }),
  )

const staffBook = (database: Database) =>
  secretary(database, (scope) =>
    appointments.create(scope, {
      patientId: third,
      providerId: A.provider,
      branchId: A.branch,
      serviceId: A.service,
      roomId: null,
      startsAt: at("09:00"),
      source: "phone",
      notes: null,
    }),
  )

const accept = (database: Database, offerId: Id) =>
  waitlist.respond(database, {
    token: waitlistToken(config.secret, A.clinic, offerId),
    action: "accept",
  })

async function join(patientId: Id, serviceId: Id = A.service): Promise<void> {
  await secretary(fixture.db.database, (scope) =>
    waitlist.create(scope, {
      patientId,
      providerId: A.provider,
      branchId: A.branch,
      serviceId,
      dateFrom: FUTURE_DATE,
      dateTo: FUTURE_DATE,
    }),
  )
}

async function addAppointment(appointmentId: Id, time: string, end: string) {
  await fixture.db.admin.query(
    `INSERT INTO appointments (id,clinic_id,patient_id,provider_id,service_id,branch_id,starts_at,ends_at,status,source,booking_code)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'booked','phone','RACE00000001')`,
    [
      appointmentId,
      A.clinic,
      A.patient,
      A.provider,
      A.service,
      A.branch,
      at(time),
      at(end),
    ],
  )
}

async function offers() {
  const result = await fixture.db.admin.query<{
    id: Id
    patient_id: Id
    status: string
  }>(
    `SELECT o.id, e.patient_id, o.status FROM waitlist_offers o
     JOIN waitlist_entries e ON e.id = o.entry_id
     ORDER BY o.created_at, o.starts_at`,
  )
  return result.rows
}

async function liveAppointments() {
  const result = await fixture.db.admin.query<{ patient_id: Id }>(
    "SELECT patient_id FROM appointments WHERE clinic_id = $1 AND status IN ('booked', 'confirmed') ORDER BY starts_at",
    [A.clinic],
  )
  return result.rows.map((row) => row.patient_id)
}

async function waitForBlockedConnection(): Promise<void> {
  for (let i = 0; i < 150; i += 1) {
    const result = await fixture.db.admin.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
    )
    if ((result.rows[0]?.n ?? 0) > 0) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error("The second transaction never waited on a lock")
}

// Runs `first` up to the point of commit, starts `second`, proves that it is
// waiting on a lock held by `first`, then lets `first` commit.
async function collide<A1, B1>(
  first: (database: Database) => Promise<A1>,
  second: (database: Database) => Promise<B1>,
): Promise<[PromiseSettledResult<A1>, PromiseSettledResult<B1>]> {
  let reached = () => {}
  let release = () => {}
  const atCommit = new Promise<void>((resolve) => {
    reached = resolve
  })
  const released = new Promise<void>((resolve) => {
    release = resolve
  })
  let held = false
  const pausing: Database = {
    close: async () => {},
    transaction: (run) =>
      fixture.db.database.transaction(async (tx) => {
        const result = await run(tx)
        if (!held) {
          held = true
          reached()
          await released
        }
        return result
      }),
  }
  const one = Promise.allSettled([first(pausing)])
  await Promise.race([atCommit, one])
  const two = Promise.allSettled([second(fixture.db.database)])
  try {
    await waitForBlockedConnection()
  } finally {
    release()
  }
  return [(await one)[0], (await two)[0]]
}

const statusOf = (result: PromiseSettledResult<unknown>) =>
  result.status === "fulfilled"
    ? "ok"
    : (result.reason as { status?: number }).status

describe.skipIf(!isPostgresMode)(
  "waiting list races on two PostgreSQL connections",
  () => {
    beforeAll(async () => {
      fixture = await createFixture(() => {})
      await fixture.db.admin.query(
        "INSERT INTO services (id,clinic_id,name_ar,kind,duration_min,price_piastres) VALUES ($1,$2,'كشف طويل','consultation',60,20000)",
        [longService, A.clinic],
      )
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
      for (const table of [
        "waitlist_offers",
        "waitlist_entries",
        "appointment_events",
        "outbound_messages",
      ]) {
        await fixture.db.admin.query(`DELETE FROM ${table}`)
      }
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

    // A 60-minute offer at 09:00 and a 30-minute offer at 09:30 overlap.
    async function overlappingOffers() {
      await join(second, longService)
      await join(third)
      await cancel(fixture.db.database, A.appointment)
      await addAppointment(lateAppointment, "09:30", "10:00")
      await cancel(fixture.db.database, lateAppointment)
      const [early, late] = await offers()
      expect([early?.patient_id, late?.patient_id]).toEqual([second, third])
      return { early: early?.id ?? "", late: late?.id ?? "" }
    }

    it("lets only one of two patients take the same time", async () => {
      const { early, late } = await overlappingOffers()
      const [won, lost] = await collide(
        (db) => accept(db, early),
        (db) => accept(db, late),
      )
      expect([statusOf(won), statusOf(lost)]).toEqual(["ok", 409])
      expect(await liveAppointments()).toEqual([second])
      expect((await offers()).map((row) => row.status)).toEqual([
        "accepted",
        "unavailable",
      ])
    })

    it("books one appointment when one link is pressed twice", async () => {
      await join(second)
      await cancel(fixture.db.database, A.appointment)
      const offerId = (await offers())[0]?.id ?? ""
      const [won, lost] = await collide(
        (db) => accept(db, offerId),
        (db) => accept(db, offerId),
      )
      expect([statusOf(won), statusOf(lost)]).toEqual(["ok", 400])
      expect(await liveAppointments()).toEqual([second])
    })

    // The sender runs three hours ahead, past the offer's two-hour life, while
    // the patient's request is still inside it.
    const expire = (database: Database) =>
      createWaitlistDispatcher({
        runInClinic: (clinicId, fn) =>
          database.transaction(async (tx) => {
            await tx.setRole("clinic_app")
            await tx.setLocal("app.clinic_id", clinicId)
            return fn({ clinicId, orm: tx.orm })
          }),
        channels: createFakeChannels(),
        secret: config.secret,
        reserveText: async () => true,
        publicOrigin: config.trustedOrigin,
        now: () => new Date(Date.now() + 3 * 60 * 60_000).toISOString(),
      })(A.clinic)

    async function twoWaiting() {
      await join(second)
      await join(third)
      await cancel(fixture.db.database, A.appointment)
      return (await offers())[0]?.id ?? ""
    }

    it("keeps the booking when acceptance beats expiry", async () => {
      const offerId = await twoWaiting()
      const [accepted, expired] = await collide(
        (db) => accept(db, offerId),
        expire,
      )
      expect([statusOf(accepted), statusOf(expired)]).toEqual(["ok", "ok"])
      expect((await offers()).map((row) => row.status)).toEqual(["accepted"])
      expect(await liveAppointments()).toEqual([second])
    })

    it("refuses acceptance when expiry wins and moves on", async () => {
      const offerId = await twoWaiting()
      const [expired, accepted] = await collide(expire, (db) =>
        accept(db, offerId),
      )
      expect([statusOf(expired), statusOf(accepted)]).toEqual(["ok", 400])
      expect(await offers()).toMatchObject([
        { patient_id: second, status: "expired" },
        { patient_id: third, status: "pending" },
      ])
      expect(await liveAppointments()).toEqual([])
    })

    it("refuses the offer when reception books first", async () => {
      await join(second)
      await cancel(fixture.db.database, A.appointment)
      const offerId = (await offers())[0]?.id ?? ""
      const [booked, accepted] = await collide(staffBook, (db) =>
        accept(db, offerId),
      )
      expect([statusOf(booked), statusOf(accepted)]).toEqual(["ok", 409])
      expect(await liveAppointments()).toEqual([third])
      expect((await offers())[0]?.status).toBe("unavailable")
    })

    it("refuses reception when the offer is accepted first", async () => {
      await join(second)
      await cancel(fixture.db.database, A.appointment)
      const offerId = (await offers())[0]?.id ?? ""
      const [accepted, booked] = await collide(
        (db) => accept(db, offerId),
        staffBook,
      )
      expect([statusOf(accepted), statusOf(booked)]).toEqual(["ok", 409])
      expect(await liveAppointments()).toEqual([second])
    })

    it("offers two cancellations to two different patients", async () => {
      await join(second)
      await join(third)
      await addAppointment(lateAppointment, "09:30", "10:00")
      const [one, two] = await collide(
        (db) => cancel(db, A.appointment),
        (db) => cancel(db, lateAppointment),
      )
      expect([statusOf(one), statusOf(two)]).toEqual(["ok", "ok"])
      expect(await offers()).toMatchObject([
        { patient_id: second, status: "pending" },
        { patient_id: third, status: "pending" },
      ])
    })
  },
)
