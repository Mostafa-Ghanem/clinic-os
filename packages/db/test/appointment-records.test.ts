import { asc, eq } from "drizzle-orm"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import {
  appointmentEvents,
  queueEntries,
} from "../src/schema/appointment-records.ts"
import { branches, clinics } from "../src/schema/locations.ts"
import { patients } from "../src/schema/patients.ts"
import { appointments } from "../src/schema/scheduling.ts"
import { services } from "../src/schema/services.ts"
import { memberships, providers, users } from "../src/schema/staff.ts"
import {
  createTestDatabase,
  getSqlState,
  type TestDatabase,
} from "./database.ts"
import {
  verifyAllTenantTables,
  verifyIsolationWithoutRls,
  verifyTenantIsolation,
} from "./isolation.ts"

const CLINIC_A = "018f0f0f-0000-7000-8000-000000000001"
const CLINIC_B = "018f0f0f-0000-7000-8000-000000000002"

const USER_A = "018f0f0f-0000-7000-8000-000000007001"
const USER_B = "018f0f0f-0000-7000-8000-000000007002"

const MEMBERSHIP_A = "018f0f0f-0000-7000-8000-000000007101"
const MEMBERSHIP_B = "018f0f0f-0000-7000-8000-000000007102"

const PROVIDER_A = "018f0f0f-0000-7000-8000-000000007201"
const PROVIDER_B = "018f0f0f-0000-7000-8000-000000007202"

const BRANCH_A = "018f0f0f-0000-7000-8000-000000007301"
const BRANCH_B = "018f0f0f-0000-7000-8000-000000007302"

const PATIENT_A = "018f0f0f-0000-7000-8000-000000007401"
const PATIENT_B = "018f0f0f-0000-7000-8000-000000007402"

const SERVICE_A = "018f0f0f-0000-7000-8000-000000007501"
const SERVICE_B = "018f0f0f-0000-7000-8000-000000007502"

const APPT_A = "018f0f0f-0000-7000-8000-000000007601"
const APPT_A2 = "018f0f0f-0000-7000-8000-000000007602"
const APPT_B = "018f0f0f-0000-7000-8000-000000007603"

const EVENT_A_1 = "018f0f0f-0000-7000-8000-000000007701"
const EVENT_B_1 = "018f0f0f-0000-7000-8000-000000007702"
const EVENT_B2 = "018f0f0f-0000-7000-8000-000000007703"
const EVENT_A_2 = "018f0f0f-0000-7000-8000-000000007704"
const EVENT_A_3 = "018f0f0f-0000-7000-8000-000000007705"
const EVENT_BAD = "018f0f0f-0000-7000-8000-000000007706"

const QUEUE_A = "018f0f0f-0000-7000-8000-000000007801"
const QUEUE_B = "018f0f0f-0000-7000-8000-000000007802"
const QUEUE_B2 = "018f0f0f-0000-7000-8000-000000007803"
const QUEUE_A2 = "018f0f0f-0000-7000-8000-000000007804"
const QUEUE_DUP = "018f0f0f-0000-7000-8000-000000007805"
const QUEUE_BAD = "018f0f0f-0000-7000-8000-000000007806"

const email = (local: string) =>
  `${local}${String.fromCharCode(64)}example.test`

const T0900 = "2026-12-23T09:00:00.000Z"
const T0910 = "2026-12-23T09:10:00.000Z"
const T0920 = "2026-12-23T09:20:00.000Z"
const T1000 = "2026-12-23T10:00:00.000Z"
const T1030 = "2026-12-23T10:30:00.000Z"
const T1100 = "2026-12-23T11:00:00.000Z"

describe("appointment_events and queue_entries schema, checks, and tenant isolation", () => {
  let testDb: TestDatabase

  beforeAll(async () => {
    testDb = await createTestDatabase()

    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      await tx.orm.insert(users).values([
        { id: USER_A, name: "طبيب أ", email: email("rec-a") },
        { id: USER_B, name: "طبيب ب", email: email("rec-b") },
      ])
    })

    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_A)

      await tx.orm.insert(clinics).values({
        id: CLINIC_A,
        name: "عيادة تجريبية أ",
        slug: "demo-a",
      })
      await tx.orm.insert(branches).values({
        id: BRANCH_A,
        clinicId: CLINIC_A,
        name: "الفرع الأول",
      })
      await tx.orm.insert(memberships).values({
        id: MEMBERSHIP_A,
        clinicId: CLINIC_A,
        userId: USER_A,
        role: "doctor",
      })
      await tx.orm.insert(providers).values({
        id: PROVIDER_A,
        clinicId: CLINIC_A,
        userId: USER_A,
        displayName: "د. أ",
      })
      await tx.orm.insert(patients).values({
        id: PATIENT_A,
        clinicId: CLINIC_A,
        fullName: "مريض أ",
        fullNameNormalized: "مريض ا",
        sex: "unknown",
      })
      await tx.orm.insert(services).values({
        id: SERVICE_A,
        clinicId: CLINIC_A,
        nameAr: "كشف",
        kind: "consultation",
        durationMin: 30,
        pricePiastres: 10000,
      })
      await tx.orm.insert(appointments).values([
        {
          id: APPT_A,
          clinicId: CLINIC_A,
          patientId: PATIENT_A,
          providerId: PROVIDER_A,
          serviceId: SERVICE_A,
          branchId: BRANCH_A,
          startsAt: T1000,
          endsAt: T1030,
          status: "booked",
          source: "phone",
          bookingCode: "RECCODE00001",
        },
        {
          id: APPT_A2,
          clinicId: CLINIC_A,
          patientId: PATIENT_A,
          providerId: PROVIDER_A,
          serviceId: SERVICE_A,
          branchId: BRANCH_A,
          startsAt: T1030,
          endsAt: T1100,
          status: "arrived",
          source: "walk_in",
          bookingCode: "RECCODE00002",
        },
      ])
      await tx.orm.insert(appointmentEvents).values({
        id: EVENT_A_1,
        clinicId: CLINIC_A,
        appointmentId: APPT_A,
        fromStatus: null,
        toStatus: "booked",
        actorId: USER_A,
        at: T0900,
      })
      await tx.orm.insert(queueEntries).values({
        id: QUEUE_A,
        clinicId: CLINIC_A,
        appointmentId: APPT_A,
        position: 1,
      })
    })

    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_B)

      await tx.orm.insert(clinics).values({
        id: CLINIC_B,
        name: "عيادة تجريبية ب",
        slug: "demo-b",
      })
      await tx.orm.insert(branches).values({
        id: BRANCH_B,
        clinicId: CLINIC_B,
        name: "الفرع الرئيسي",
      })
      await tx.orm.insert(memberships).values({
        id: MEMBERSHIP_B,
        clinicId: CLINIC_B,
        userId: USER_B,
        role: "doctor",
      })
      await tx.orm.insert(providers).values({
        id: PROVIDER_B,
        clinicId: CLINIC_B,
        userId: USER_B,
        displayName: "د. ب",
      })
      await tx.orm.insert(patients).values({
        id: PATIENT_B,
        clinicId: CLINIC_B,
        fullName: "مريض ب",
        fullNameNormalized: "مريض ب",
        sex: "unknown",
      })
      await tx.orm.insert(services).values({
        id: SERVICE_B,
        clinicId: CLINIC_B,
        nameAr: "كشف",
        kind: "consultation",
        durationMin: 30,
        pricePiastres: 10000,
      })
      await tx.orm.insert(appointments).values({
        id: APPT_B,
        clinicId: CLINIC_B,
        patientId: PATIENT_B,
        providerId: PROVIDER_B,
        serviceId: SERVICE_B,
        branchId: BRANCH_B,
        startsAt: T1000,
        endsAt: T1030,
        status: "booked",
        source: "phone",
        bookingCode: "RECCODE00001",
      })
      await tx.orm.insert(appointmentEvents).values({
        id: EVENT_B_1,
        clinicId: CLINIC_B,
        appointmentId: APPT_B,
        fromStatus: null,
        toStatus: "booked",
        actorId: USER_B,
        at: T0900,
      })
      await tx.orm.insert(queueEntries).values({
        id: QUEUE_B,
        clinicId: CLINIC_B,
        appointmentId: APPT_B,
        position: 1,
      })
    })
  })

  afterAll(async () => {
    await testDb?.close()
  })

  it("audits all tenant tables including appointment_events and queue_entries", async () => {
    await verifyAllTenantTables(testDb)
  })

  it("passes the M1 tenant isolation matrix on append-only appointment_events and queue_entries", async () => {
    await verifyTenantIsolation(testDb, {
      table: "appointment_events",
      clinicA: CLINIC_A,
      clinicB: CLINIC_B,
      rowIdA: EVENT_A_1,
      rowIdB: EVENT_B_1,
      appendOnly: true,
      updateColumn: "to_status",
      foreignInsert: {
        id: EVENT_B2,
        clinic_id: CLINIC_B,
        appointment_id: APPT_B,
        from_status: "booked",
        to_status: "confirmed",
        actor_id: USER_B,
        at: T0910,
      },
    })

    await verifyTenantIsolation(testDb, {
      table: "queue_entries",
      clinicA: CLINIC_A,
      clinicB: CLINIC_B,
      rowIdA: QUEUE_A,
      rowIdB: QUEUE_B,
      updateColumn: "position",
      foreignInsert: {
        id: QUEUE_B2,
        clinic_id: CLINIC_B,
        appointment_id: APPT_B,
        position: 2,
      },
    })
  })

  it("exposes cross-tenant queue_entries in disposable negative control without RLS", async () => {
    await verifyIsolationWithoutRls(testDb, "queue_entries", [QUEUE_A, QUEUE_B])
  })

  it("orders appointment_events deterministically by at then id", async () => {
    try {
      await testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)

        await tx.orm.insert(appointmentEvents).values([
          {
            id: EVENT_A_3,
            clinicId: CLINIC_A,
            appointmentId: APPT_A,
            fromStatus: "booked",
            toStatus: "confirmed",
            actorId: USER_A,
            at: T0910,
          },
          {
            id: EVENT_A_2,
            clinicId: CLINIC_A,
            appointmentId: APPT_A,
            fromStatus: "confirmed",
            toStatus: "arrived",
            actorId: USER_A,
            at: T0910,
          },
        ])

        const ordered = await tx.orm
          .select({ id: appointmentEvents.id })
          .from(appointmentEvents)
          .where(eq(appointmentEvents.appointmentId, APPT_A))
          .orderBy(asc(appointmentEvents.at), asc(appointmentEvents.id))

        expect(ordered.map((row) => row.id)).toEqual([
          EVENT_A_1,
          EVENT_A_2,
          EVENT_A_3,
        ])
      })
    } finally {
      await testDb.admin.query(
        "DELETE FROM public.appointment_events WHERE id = ANY($1::uuid[])",
        [[EVENT_A_2, EVENT_A_3]],
      )
    }
  })

  it("rejects same-status transition (booked->booked) and nonexistent status on appointment_events with 23514", async () => {
    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(appointmentEvents).values({
          id: EVENT_BAD,
          clinicId: CLINIC_A,
          appointmentId: APPT_A,
          fromStatus: "booked",
          toStatus: "booked",
          actorId: USER_A,
          at: T0910,
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23514")

    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.query(
          `INSERT INTO public.appointment_events
             (id, clinic_id, appointment_id, from_status, to_status, actor_id, at)
           VALUES ($1, $2, $3, 'booked', 'rescheduled', $4, $5)`,
          [EVENT_BAD, CLINIC_A, APPT_A, USER_A, T0910],
        )
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23514")
  })

  it("rejects appointment_events referencing clinic B appointment or clinic B actor with 23503", async () => {
    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(appointmentEvents).values({
          id: EVENT_BAD,
          clinicId: CLINIC_A,
          appointmentId: APPT_B,
          fromStatus: "booked",
          toStatus: "confirmed",
          actorId: USER_A,
          at: T0910,
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23503")

    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(appointmentEvents).values({
          id: EVENT_BAD,
          clinicId: CLINIC_A,
          appointmentId: APPT_A,
          fromStatus: "booked",
          toStatus: "confirmed",
          actorId: USER_B,
          at: T0910,
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23503")
  })

  it("allows queue position 1 with no timestamps and equal called_at/entered_at instant", async () => {
    try {
      await testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)

        const inserted = await tx.orm
          .insert(queueEntries)
          .values({
            id: QUEUE_A2,
            clinicId: CLINIC_A,
            appointmentId: APPT_A2,
            position: 2,
            calledAt: T0910,
            enteredAt: T0910,
          })
          .returning()

        expect(inserted[0]?.calledAt).toBe(inserted[0]?.enteredAt)
      })
    } finally {
      await testDb.admin.query(
        "DELETE FROM public.queue_entries WHERE id = $1",
        [QUEUE_A2],
      )
    }
  })

  it("rejects queue position 0, entered without called, entered before called, and left before entered with 23514", async () => {
    const invalidQueueCases: Array<{
      position: number
      calledAt?: string | null
      enteredAt?: string | null
      leftAt?: string | null
    }> = [
      { position: 0 },
      { position: 2, calledAt: null, enteredAt: T0910 },
      { position: 2, calledAt: T0920, enteredAt: T0910 },
      { position: 2, calledAt: T0900, enteredAt: T0920, leftAt: T0910 },
    ]

    for (const bad of invalidQueueCases) {
      await expect(
        testDb.database.transaction(async (tx) => {
          await tx.setRole("clinic_app")
          await tx.setLocal("app.clinic_id", CLINIC_A)
          await tx.orm.insert(queueEntries).values({
            id: QUEUE_BAD,
            clinicId: CLINIC_A,
            appointmentId: APPT_A2,
            position: bad.position,
            calledAt: bad.calledAt ?? null,
            enteredAt: bad.enteredAt ?? null,
            leftAt: bad.leftAt ?? null,
          })
        }),
      ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23514")
    }
  })

  it("rejects duplicate queue_entry per appointment even after soft-delete with 23505", async () => {
    try {
      await testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(queueEntries).values({
          id: QUEUE_A2,
          clinicId: CLINIC_A,
          appointmentId: APPT_A2,
          position: 2,
        })
        await tx.orm
          .update(queueEntries)
          .set({ deletedAt: T0920, updatedAt: T0920 })
          .where(eq(queueEntries.id, QUEUE_A2))
      })

      await expect(
        testDb.database.transaction(async (tx) => {
          await tx.setRole("clinic_app")
          await tx.setLocal("app.clinic_id", CLINIC_A)
          await tx.orm.insert(queueEntries).values({
            id: QUEUE_DUP,
            clinicId: CLINIC_A,
            appointmentId: APPT_A2,
            position: 3,
          })
        }),
      ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23505")
    } finally {
      await testDb.admin.query(
        "DELETE FROM public.queue_entries WHERE id = $1",
        [QUEUE_A2],
      )
    }
  })

  it("rejects clinic A queue_entry referencing clinic B appointment with 23503", async () => {
    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(queueEntries).values({
          id: QUEUE_BAD,
          clinicId: CLINIC_A,
          appointmentId: APPT_B,
          position: 2,
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23503")
  })
})
