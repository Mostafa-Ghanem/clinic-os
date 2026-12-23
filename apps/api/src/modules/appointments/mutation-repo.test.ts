import {
  appointmentEvents,
  queueEntries,
} from "@clinic-os/db/schema/appointment-records"
import { auditLog } from "@clinic-os/db/schema/audit"
import { branches, clinics } from "@clinic-os/db/schema/locations"
import { patients } from "@clinic-os/db/schema/patients"
import { appointments } from "@clinic-os/db/schema/scheduling"
import { services } from "@clinic-os/db/schema/services"
import { memberships, providers, users } from "@clinic-os/db/schema/staff"
import { createTestDatabase, type TestDatabase } from "@clinic-os/db/test"
import { and, eq, sql } from "drizzle-orm"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { type TenantContext, withTenant } from "../../lib/tenancy.ts"
import {
  appendAudit,
  appendEvent,
  enqueue,
  enter,
  finish,
  lockAppointment,
  removeWaiting,
  updateAppointment,
} from "./mutation-repo.ts"

const isPostgresMode =
  process.env.CLINIC_DB_MODE?.trim() === "postgres" ||
  Boolean(process.env.CLINIC_TEST_ADMIN_URL?.trim())

const CLINIC_A = "018f0f0f-0000-7000-8000-00000000a001"
const CLINIC_B = "018f0f0f-0000-7000-8000-00000000a002"
const USER_A = "018f0f0f-0000-7000-8000-00000000a101"
const USER_B = "018f0f0f-0000-7000-8000-00000000a102"
const BRANCH_A1 = "018f0f0f-0000-7000-8000-00000000a301"
const BRANCH_A2 = "018f0f0f-0000-7000-8000-00000000a302"
const BRANCH_B1 = "018f0f0f-0000-7000-8000-00000000a303"
const PROVIDER_A = "018f0f0f-0000-7000-8000-00000000a401"
const PROVIDER_B = "018f0f0f-0000-7000-8000-00000000a402"
const SERVICE_A = "018f0f0f-0000-7000-8000-00000000a501"
const SERVICE_B = "018f0f0f-0000-7000-8000-00000000a502"
const PATIENT_A = "018f0f0f-0000-7000-8000-00000000a601"
const PATIENT_B = "018f0f0f-0000-7000-8000-00000000a602"
const AP = [
  "018f0f0f-0000-7000-8000-00000000a701",
  "018f0f0f-0000-7000-8000-00000000a702",
  "018f0f0f-0000-7000-8000-00000000a703",
  "018f0f0f-0000-7000-8000-00000000a704",
  "018f0f0f-0000-7000-8000-00000000a705",
] as const
const AP_B = "018f0f0f-0000-7000-8000-00000000a706"
const RACE = [
  "018f0f0f-0000-7000-8000-00000000a711",
  "018f0f0f-0000-7000-8000-00000000a712",
  "018f0f0f-0000-7000-8000-00000000a713",
] as const

const T1 = "2026-01-07T06:00:00.000Z"
const T2 = "2026-01-07T06:10:00.000Z"
const T3 = "2026-01-07T06:20:00.000Z"

const email = (local: string) =>
  `${local}${String.fromCharCode(64)}example.test`
const uid = (n: number) =>
  `018f0f0f-0000-7000-8000-00000000b${String(n).padStart(3, "0")}`

// Converts a database timestamp string to UTC milliseconds.
const utc = (value: string | null): string | null =>
  value === null
    ? null
    : new Date(
        value.replace(" ", "T").replace(/([+-]\d{2})$/, "$1:00"),
      ).toISOString()

let testDb: TestDatabase

function appt(
  id: string,
  clinicId: string,
  branchId: string,
  providerId: string,
  serviceId: string,
  patientId: string,
  startsAt: string,
  code: string,
) {
  const start = new Date(startsAt)
  return {
    id,
    clinicId,
    patientId,
    providerId,
    serviceId,
    branchId,
    startsAt,
    endsAt: new Date(start.getTime() + 30 * 60_000).toISOString(),
    status: "booked" as const,
    source: "phone" as const,
    bookingCode: code,
  }
}

async function seedClinic(
  clinicId: string,
  userId: string,
  branchIds: readonly string[],
  providerId: string,
  serviceId: string,
  patientId: string,
  rows: ReturnType<typeof appt>[],
) {
  await testDb.database.transaction(async (tx) => {
    await tx.setRole("clinic_app")
    await tx.setLocal("app.clinic_id", clinicId)
    await tx.orm.insert(clinics).values({
      id: clinicId,
      name: `عيادة ${clinicId.slice(-4)}`,
      slug: `mut-${clinicId.slice(-4)}`,
    })
    await tx.orm.insert(memberships).values({
      id: uid(Number(clinicId.slice(-1)) * 10 + 1),
      clinicId,
      userId,
      role: "owner",
    })
    await tx.orm.insert(branches).values(
      branchIds.map((id, index) => ({
        id,
        clinicId,
        name: `فرع ${index + 1}`,
      })),
    )
    await tx.orm.insert(providers).values({
      id: providerId,
      clinicId,
      userId,
      displayName: "طبيب تجريبي",
    })
    await tx.orm.insert(services).values({
      id: serviceId,
      clinicId,
      nameAr: "خدمة تجريبية",
      kind: "consultation",
      durationMin: 30,
      pricePiastres: 100000,
    })
    await tx.orm.insert(patients).values({
      id: patientId,
      clinicId,
      fullName: "مريض تجريبي",
      fullNameNormalized: "مريض تجريبي",
      sex: "unknown",
    })
    await tx.orm.insert(appointments).values(rows)
  })
}

function scopeA<Result>(run: (scope: TenantContext) => Promise<Result>) {
  return withTenant(testDb.database, CLINIC_A, USER_A, run)
}

describe("appointment mutation repository", () => {
  beforeAll(async () => {
    testDb = await createTestDatabase()
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      await tx.orm.insert(users).values([
        { id: USER_A, name: "طبيب أ", email: email("mut-a") },
        { id: USER_B, name: "طبيب ب", email: email("mut-b") },
      ])
    })
    await seedClinic(
      CLINIC_A,
      USER_A,
      [BRANCH_A1, BRANCH_A2],
      PROVIDER_A,
      SERVICE_A,
      PATIENT_A,
      [
        appt(
          AP[0],
          CLINIC_A,
          BRANCH_A1,
          PROVIDER_A,
          SERVICE_A,
          PATIENT_A,
          "2026-01-07T07:00:00.000Z",
          "MUTA00000001",
        ),
        appt(
          AP[1],
          CLINIC_A,
          BRANCH_A1,
          PROVIDER_A,
          SERVICE_A,
          PATIENT_A,
          "2026-01-07T07:30:00.000Z",
          "MUTA00000002",
        ),
        appt(
          AP[2],
          CLINIC_A,
          BRANCH_A1,
          PROVIDER_A,
          SERVICE_A,
          PATIENT_A,
          "2026-01-07T08:00:00.000Z",
          "MUTA00000003",
        ),
        appt(
          AP[3],
          CLINIC_A,
          BRANCH_A1,
          PROVIDER_A,
          SERVICE_A,
          PATIENT_A,
          "2026-01-08T07:00:00.000Z",
          "MUTA00000004",
        ),
        appt(
          AP[4],
          CLINIC_A,
          BRANCH_A2,
          PROVIDER_A,
          SERVICE_A,
          PATIENT_A,
          "2026-01-07T09:00:00.000Z",
          "MUTA00000005",
        ),
        appt(
          RACE[0],
          CLINIC_A,
          BRANCH_A1,
          PROVIDER_A,
          SERVICE_A,
          PATIENT_A,
          "2026-01-10T10:00:00.000Z",
          "MUTARACE0001",
        ),
        appt(
          RACE[1],
          CLINIC_A,
          BRANCH_A1,
          PROVIDER_A,
          SERVICE_A,
          PATIENT_A,
          "2026-01-10T10:30:00.000Z",
          "MUTARACE0002",
        ),
        appt(
          RACE[2],
          CLINIC_A,
          BRANCH_A2,
          PROVIDER_A,
          SERVICE_A,
          PATIENT_A,
          "2026-01-10T11:00:00.000Z",
          "MUTARACE0003",
        ),
      ],
    )
    await seedClinic(
      CLINIC_B,
      USER_B,
      [BRANCH_B1],
      PROVIDER_B,
      SERVICE_B,
      PATIENT_B,
      [
        appt(
          AP_B,
          CLINIC_B,
          BRANCH_B1,
          PROVIDER_B,
          SERVICE_B,
          PATIENT_B,
          "2026-01-07T07:00:00.000Z",
          "MUTA0000000B",
        ),
      ],
    )
  })

  afterAll(async () => {
    await testDb.close()
  })

  it("allocates positions per branch and Cairo day, skipping soft-deleted rows", async () => {
    await scopeA(async (scope) => {
      const positions: number[] = []
      for (const id of [AP[0], AP[1]]) {
        await lockAppointment(scope, id)
        positions.push(
          await enqueue(scope, {
            id: uid(1 + positions.length),
            appointmentId: id,
            now: T1,
          }),
        )
      }
      await removeWaiting(scope, AP[1], T1)
      await lockAppointment(scope, AP[2])
      positions.push(
        await enqueue(scope, { id: uid(3), appointmentId: AP[2], now: T1 }),
      )
      await lockAppointment(scope, AP[3])
      positions.push(
        await enqueue(scope, { id: uid(4), appointmentId: AP[3], now: T1 }),
      )
      await lockAppointment(scope, AP[4])
      positions.push(
        await enqueue(scope, { id: uid(5), appointmentId: AP[4], now: T1 }),
      )
      expect(positions).toEqual([1, 2, 3, 1, 1])
    })

    // Other clinic B never contributes to clinic A's numbering.
    const positionB = await withTenant(
      testDb.database,
      CLINIC_B,
      USER_B,
      async (scope) => {
        await lockAppointment(scope, AP_B)
        return enqueue(scope, { id: uid(6), appointmentId: AP_B, now: T1 })
      },
    )
    expect(positionB).toBe(1)
  })

  it("moves queue timestamps through enter and finish and soft-deletes cancellations", async () => {
    await scopeA(async (scope) => {
      const [before] = await scope.orm
        .select({
          calledAt: queueEntries.calledAt,
          enteredAt: queueEntries.enteredAt,
          leftAt: queueEntries.leftAt,
        })
        .from(queueEntries)
        .where(eq(queueEntries.appointmentId, AP[2]))
      expect(before).toEqual({ calledAt: null, enteredAt: null, leftAt: null })

      await lockAppointment(scope, AP[2])
      await enter(scope, AP[2], T2)
      await finish(scope, AP[2], T3)
      const [after] = await scope.orm
        .select({
          calledAt: queueEntries.calledAt,
          enteredAt: queueEntries.enteredAt,
          leftAt: queueEntries.leftAt,
        })
        .from(queueEntries)
        .where(eq(queueEntries.appointmentId, AP[2]))
      expect({
        calledAt: utc(after?.calledAt ?? null),
        enteredAt: utc(after?.enteredAt ?? null),
        leftAt: utc(after?.leftAt ?? null),
      }).toEqual({ calledAt: T2, enteredAt: T2, leftAt: T3 })

      await removeWaiting(scope, AP[3], T3)
      const [cancelled] = await scope.orm
        .select({ deletedAt: queueEntries.deletedAt })
        .from(queueEntries)
        .where(eq(queueEntries.appointmentId, AP[3]))
      expect(utc(cancelled?.deletedAt ?? null)).toBe(T3)
      await expect(enter(scope, AP[3], T3)).rejects.toThrow(
        "Invariant violated",
      )
    })
  })

  it("scopes lock reads, and writes event and audit rows with the scope actor", async () => {
    expect(
      await withTenant(testDb.database, CLINIC_B, USER_B, (scope) =>
        lockAppointment(scope, AP[4]),
      ),
    ).toBeUndefined()
    expect(
      await scopeA((scope) => lockAppointment(scope, AP_B)),
    ).toBeUndefined()

    await scopeA(async (scope) => {
      const locked = await lockAppointment(scope, AP[4])
      expect(locked).toMatchObject({
        status: "booked",
        providerUserId: USER_A,
        startsAt: "2026-01-07T09:00:00.000Z",
      })
      await updateAppointment(scope, AP[4], { status: "arrived" }, T2)
      await appendEvent(scope, {
        id: uid(7),
        appointmentId: AP[4],
        fromStatus: "booked",
        toStatus: "arrived",
        at: T2,
      })
      await appendAudit(scope, {
        id: uid(8),
        entityId: AP[4],
        action: "status_change",
        diffJson: { fromStatus: "booked", toStatus: "arrived" },
        createdAt: T2,
      })
    })

    await scopeA(async (scope) => {
      const [event] = await scope.orm
        .select({
          actorId: appointmentEvents.actorId,
          at: appointmentEvents.at,
        })
        .from(appointmentEvents)
        .where(eq(appointmentEvents.appointmentId, AP[4]))
      const [audit] = await scope.orm
        .select({ actorId: auditLog.actorId, entity: auditLog.entity })
        .from(auditLog)
        .where(
          and(
            eq(auditLog.entityId, AP[4]),
            eq(auditLog.action, "status_change"),
          ),
        )
      expect(event).toEqual({ actorId: USER_A, at: expect.any(String) })
      expect(utc(event?.at ?? null)).toBe(T2)
      expect(audit).toEqual({ actorId: USER_A, entity: "appointment" })
    })
  })

  it.skipIf(!isPostgresMode)(
    "serializes two guard scopes on separate PIDs into positions 1 and 2 (postgres CI only)",
    async () => {
      // Both scopes meet at the barrier before either takes the branch lock.
      let arrived = 0
      let release = () => {}
      const barrier = new Promise<void>((resolve) => {
        release = resolve
      })
      const pids: number[] = []
      const race = (appointmentId: string, id: string) =>
        withTenant(testDb.database, CLINIC_A, USER_A, async (scope) => {
          const [pidRow] = await scope.orm.execute(
            sql`SELECT pg_backend_pid() AS pid`,
          )
          pids.push(Number((pidRow as { pid?: number | string }).pid))
          arrived += 1
          if (arrived === 2) release()
          await barrier
          await lockAppointment(scope, appointmentId)
          return enqueue(scope, { id, appointmentId, now: T1 })
        })

      const [first, second] = await Promise.all([
        race(RACE[0], uid(20)),
        race(RACE[1], uid(21)),
      ])
      expect(new Set(pids).size).toBe(2)
      expect([first, second].sort()).toEqual([1, 2])

      const otherBranch = await scopeA(async (scope) => {
        await lockAppointment(scope, RACE[2])
        return enqueue(scope, { id: uid(22), appointmentId: RACE[2], now: T1 })
      })
      expect(otherBranch).toBe(1)
    },
  )
})
