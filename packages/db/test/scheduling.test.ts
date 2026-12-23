import { eq } from "drizzle-orm"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { branches, clinics, rooms } from "../src/schema/locations.ts"
import { patients } from "../src/schema/patients.ts"
import {
  appointments,
  scheduleExceptions,
  schedules,
} from "../src/schema/scheduling.ts"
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

const USER_A1 = "018f0f0f-0000-7000-8000-000000006001"
const USER_A2 = "018f0f0f-0000-7000-8000-000000006002"
const USER_B = "018f0f0f-0000-7000-8000-000000006003"

const MEMBERSHIP_A1 = "018f0f0f-0000-7000-8000-000000006101"
const MEMBERSHIP_A2 = "018f0f0f-0000-7000-8000-000000006102"
const MEMBERSHIP_B = "018f0f0f-0000-7000-8000-000000006103"

const PROVIDER_A1 = "018f0f0f-0000-7000-8000-000000006201"
const PROVIDER_A2 = "018f0f0f-0000-7000-8000-000000006202"
const PROVIDER_B = "018f0f0f-0000-7000-8000-000000006203"

const BRANCH_A1 = "018f0f0f-0000-7000-8000-000000006301"
const BRANCH_A2 = "018f0f0f-0000-7000-8000-000000006302"
const BRANCH_B = "018f0f0f-0000-7000-8000-000000006303"

const ROOM_A1 = "018f0f0f-0000-7000-8000-000000006401"
const ROOM_A2 = "018f0f0f-0000-7000-8000-000000006402"
const ROOM_B = "018f0f0f-0000-7000-8000-000000006403"

const PATIENT_A = "018f0f0f-0000-7000-8000-000000006501"
const PATIENT_B = "018f0f0f-0000-7000-8000-000000006502"

const SERVICE_A = "018f0f0f-0000-7000-8000-000000006601"
const SERVICE_B = "018f0f0f-0000-7000-8000-000000006602"

const SCHEDULE_A = "018f0f0f-0000-7000-8000-000000006701"
const SCHEDULE_B = "018f0f0f-0000-7000-8000-000000006702"
const SCHEDULE_B2 = "018f0f0f-0000-7000-8000-000000006703"
const SCHEDULE_END_24 = "018f0f0f-0000-7000-8000-000000006704"
const SCHEDULE_BAD = "018f0f0f-0000-7000-8000-000000006705"

const EXCEPTION_A = "018f0f0f-0000-7000-8000-000000006801"
const EXCEPTION_B = "018f0f0f-0000-7000-8000-000000006802"
const EXCEPTION_B2 = "018f0f0f-0000-7000-8000-000000006803"
const EXCEPTION_EXTRA_1 = "018f0f0f-0000-7000-8000-000000006804"
const EXCEPTION_EXTRA_2 = "018f0f0f-0000-7000-8000-000000006805"
const EXCEPTION_DUP = "018f0f0f-0000-7000-8000-000000006806"
const EXCEPTION_BAD = "018f0f0f-0000-7000-8000-000000006807"

const APPT_A = "018f0f0f-0000-7000-8000-000000006901"
const APPT_B = "018f0f0f-0000-7000-8000-000000006902"
const APPT_B2 = "018f0f0f-0000-7000-8000-000000006903"
const APPT_TEMP_1 = "018f0f0f-0000-7000-8000-000000006904"
const APPT_TEMP_2 = "018f0f0f-0000-7000-8000-000000006905"
const APPT_TEMP_3 = "018f0f0f-0000-7000-8000-000000006906"
const APPT_TEMP_4 = "018f0f0f-0000-7000-8000-000000006907"

const email = (local: string) =>
  `${local}${String.fromCharCode(64)}example.test`

function getConstraintName(error: unknown): string | undefined {
  let current: unknown = error
  while (typeof current === "object" && current !== null) {
    const candidate = current as { constraint?: unknown; cause?: unknown }
    if (typeof candidate.constraint === "string") {
      return candidate.constraint
    }
    current = candidate.cause
  }
  return undefined
}

const T1000 = "2026-12-23T10:00:00.000Z"
const T1015 = "2026-12-23T10:15:00.000Z"
const T1030 = "2026-12-23T10:30:00.000Z"
const T1045 = "2026-12-23T10:45:00.000Z"
const T1100 = "2026-12-23T11:00:00.000Z"
const T1200 = "2026-12-23T12:00:00.000Z"
const T1215 = "2026-12-23T12:15:00.000Z"
const T1230 = "2026-12-23T12:30:00.000Z"
const T1245 = "2026-12-23T12:45:00.000Z"
const T1300 = "2026-12-23T13:00:00.000Z"
const T1400 = "2026-12-23T14:00:00.000Z"
const T1430 = "2026-12-23T14:30:00.000Z"

describe("schedules, schedule_exceptions, and appointments schema, exclusions, and isolation", () => {
  let testDb: TestDatabase

  beforeAll(async () => {
    testDb = await createTestDatabase()

    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      await tx.orm.insert(users).values([
        { id: USER_A1, name: "طبيب أ١", email: email("sched-a1") },
        { id: USER_A2, name: "طبيب أ٢", email: email("sched-a2") },
        { id: USER_B, name: "طبيب ب", email: email("sched-b") },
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
      await tx.orm.insert(branches).values([
        { id: BRANCH_A1, clinicId: CLINIC_A, name: "الفرع الأول" },
        { id: BRANCH_A2, clinicId: CLINIC_A, name: "الفرع الثاني" },
      ])
      await tx.orm.insert(rooms).values([
        {
          id: ROOM_A1,
          clinicId: CLINIC_A,
          branchId: BRANCH_A1,
          name: "غرفة ١",
          kind: "consultation",
        },
        {
          id: ROOM_A2,
          clinicId: CLINIC_A,
          branchId: BRANCH_A2,
          name: "غرفة ٢",
          kind: "consultation",
        },
      ])
      await tx.orm.insert(memberships).values([
        {
          id: MEMBERSHIP_A1,
          clinicId: CLINIC_A,
          userId: USER_A1,
          role: "doctor",
        },
        {
          id: MEMBERSHIP_A2,
          clinicId: CLINIC_A,
          userId: USER_A2,
          role: "doctor",
        },
      ])
      await tx.orm.insert(providers).values([
        {
          id: PROVIDER_A1,
          clinicId: CLINIC_A,
          userId: USER_A1,
          displayName: "د. أ١",
        },
        {
          id: PROVIDER_A2,
          clinicId: CLINIC_A,
          userId: USER_A2,
          displayName: "د. أ٢",
        },
      ])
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
      await tx.orm.insert(schedules).values({
        id: SCHEDULE_A,
        clinicId: CLINIC_A,
        providerId: PROVIDER_A1,
        branchId: BRANCH_A1,
        weekday: 1,
        startTime: "09:00",
        endTime: "17:00",
        slotMin: 30,
      })
      await tx.orm.insert(scheduleExceptions).values({
        id: EXCEPTION_A,
        clinicId: CLINIC_A,
        providerId: PROVIDER_A1,
        branchId: BRANCH_A1,
        date: "2026-12-23",
        kind: "off",
      })
      await tx.orm.insert(appointments).values({
        id: APPT_A,
        clinicId: CLINIC_A,
        patientId: PATIENT_A,
        providerId: PROVIDER_A1,
        serviceId: SERVICE_A,
        branchId: BRANCH_A1,
        roomId: ROOM_A1,
        startsAt: T1000,
        endsAt: T1030,
        status: "booked",
        source: "phone",
        bookingCode: "BOOKING00001",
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
      await tx.orm.insert(rooms).values({
        id: ROOM_B,
        clinicId: CLINIC_B,
        branchId: BRANCH_B,
        name: "غرفة ١",
        kind: "consultation",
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
      await tx.orm.insert(schedules).values({
        id: SCHEDULE_B,
        clinicId: CLINIC_B,
        providerId: PROVIDER_B,
        branchId: BRANCH_B,
        weekday: 1,
        startTime: "09:00",
        endTime: "17:00",
        slotMin: 30,
      })
      await tx.orm.insert(scheduleExceptions).values({
        id: EXCEPTION_B,
        clinicId: CLINIC_B,
        providerId: PROVIDER_B,
        branchId: BRANCH_B,
        date: "2026-12-23",
        kind: "off",
      })
      await tx.orm.insert(appointments).values({
        id: APPT_B,
        clinicId: CLINIC_B,
        patientId: PATIENT_B,
        providerId: PROVIDER_B,
        serviceId: SERVICE_B,
        branchId: BRANCH_B,
        roomId: ROOM_B,
        startsAt: T1000,
        endsAt: T1030,
        status: "booked",
        source: "phone",
        bookingCode: "BOOKING00001",
      })
    })
  })

  afterAll(async () => {
    await testDb?.close()
  })

  it("audits all tenant tables including schedules, schedule_exceptions, and appointments", async () => {
    await verifyAllTenantTables(testDb)
  })

  it("passes the M1 tenant isolation matrix on schedules, schedule_exceptions, and appointments", async () => {
    await verifyTenantIsolation(testDb, {
      table: "schedules",
      clinicA: CLINIC_A,
      clinicB: CLINIC_B,
      rowIdA: SCHEDULE_A,
      rowIdB: SCHEDULE_B,
      updateColumn: "weekday",
      foreignInsert: {
        id: SCHEDULE_B2,
        clinic_id: CLINIC_B,
        provider_id: PROVIDER_B,
        branch_id: BRANCH_B,
        weekday: 2,
        start_time: "09:00",
        end_time: "12:00",
        slot_min: 15,
      },
    })

    await verifyTenantIsolation(testDb, {
      table: "schedule_exceptions",
      clinicA: CLINIC_A,
      clinicB: CLINIC_B,
      rowIdA: EXCEPTION_A,
      rowIdB: EXCEPTION_B,
      updateColumn: "reason",
      foreignInsert: {
        id: EXCEPTION_B2,
        clinic_id: CLINIC_B,
        provider_id: PROVIDER_B,
        branch_id: BRANCH_B,
        date: "2026-12-24",
        kind: "off",
      },
    })

    await verifyTenantIsolation(testDb, {
      table: "appointments",
      clinicA: CLINIC_A,
      clinicB: CLINIC_B,
      rowIdA: APPT_A,
      rowIdB: APPT_B,
      updateColumn: "notes",
      foreignInsert: {
        id: APPT_B2,
        clinic_id: CLINIC_B,
        patient_id: PATIENT_B,
        provider_id: PROVIDER_B,
        service_id: SERVICE_B,
        branch_id: BRANCH_B,
        room_id: ROOM_B,
        starts_at: T1100,
        ends_at: T1200,
        status: "booked",
        source: "phone",
        booking_code: "BOOKING00099",
      },
    })
  })

  it("exposes cross-tenant appointments in disposable negative control without RLS", async () => {
    await verifyIsolationWithoutRls(testDb, "appointments", [APPT_A, APPT_B])
  })

  it("rejects overlapping provider appointments across rooms/branches with 23P01 and exact constraint name", async () => {
    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(appointments).values({
          id: APPT_TEMP_1,
          clinicId: CLINIC_A,
          patientId: PATIENT_A,
          providerId: PROVIDER_A1,
          serviceId: SERVICE_A,
          branchId: BRANCH_A2,
          roomId: ROOM_A2,
          startsAt: T1015,
          endsAt: T1045,
          status: "booked",
          source: "walk_in",
          bookingCode: "BOOKING00002",
        })
      }),
    ).rejects.toSatisfy(
      (error: unknown) =>
        getSqlState(error) === "23P01" &&
        getConstraintName(error) === "appointments_provider_time_excl",
    )
  })

  it("rejects overlapping nonnull room appointments for distinct providers with 23P01 and exact constraint name", async () => {
    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(appointments).values({
          id: APPT_TEMP_1,
          clinicId: CLINIC_A,
          patientId: PATIENT_A,
          providerId: PROVIDER_A2,
          serviceId: SERVICE_A,
          branchId: BRANCH_A1,
          roomId: ROOM_A1,
          startsAt: T1015,
          endsAt: T1045,
          status: "confirmed",
          source: "online",
          bookingCode: "BOOKING00003",
        })
      }),
    ).rejects.toSatisfy(
      (error: unknown) =>
        getSqlState(error) === "23P01" &&
        getConstraintName(error) === "appointments_room_time_excl",
    )
  })

  it("permits touching endpoints, distinct providers with NULL room, and overlaps with done/no_show/cancelled/deleted rows", async () => {
    try {
      await testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)

        await tx.orm.insert(appointments).values([
          {
            id: APPT_TEMP_1,
            clinicId: CLINIC_A,
            patientId: PATIENT_A,
            providerId: PROVIDER_A1,
            serviceId: SERVICE_A,
            branchId: BRANCH_A1,
            roomId: ROOM_A1,
            startsAt: T1030,
            endsAt: T1100,
            status: "booked",
            source: "phone",
            bookingCode: "BOOKING00004",
          },
          {
            id: APPT_TEMP_2,
            clinicId: CLINIC_A,
            patientId: PATIENT_A,
            providerId: PROVIDER_A2,
            serviceId: SERVICE_A,
            branchId: BRANCH_A1,
            roomId: null,
            startsAt: T1000,
            endsAt: T1030,
            status: "arrived",
            source: "walk_in",
            bookingCode: "BOOKING00005",
          },
          {
            id: APPT_TEMP_3,
            clinicId: CLINIC_A,
            patientId: PATIENT_A,
            providerId: PROVIDER_A1,
            serviceId: SERVICE_A,
            branchId: BRANCH_A1,
            roomId: ROOM_A1,
            startsAt: T1000,
            endsAt: T1030,
            status: "cancelled",
            source: "phone",
            bookingCode: "BOOKING00006",
          },
          {
            id: APPT_TEMP_4,
            clinicId: CLINIC_A,
            patientId: PATIENT_A,
            providerId: PROVIDER_A1,
            serviceId: SERVICE_A,
            branchId: BRANCH_A1,
            roomId: ROOM_A1,
            startsAt: T1000,
            endsAt: T1030,
            status: "done",
            source: "phone",
            bookingCode: "BOOKING00007",
            deletedAt: T1100,
          },
        ])
      })
    } finally {
      await testDb.admin.query(
        "DELETE FROM public.appointments WHERE id = ANY($1::uuid[])",
        [[APPT_TEMP_1, APPT_TEMP_2, APPT_TEMP_3, APPT_TEMP_4]],
      )
    }
  })

  it("rejects wrong-branch room and foreign patient/provider/service/branch references with 23503", async () => {
    const badFks: Array<Partial<typeof appointments.$inferInsert>> = [
      { branchId: BRANCH_A1, roomId: ROOM_A2 },
      { patientId: PATIENT_B },
      { providerId: PROVIDER_B },
      { serviceId: SERVICE_B },
      { branchId: BRANCH_B, roomId: null },
    ]

    for (const [index, override] of badFks.entries()) {
      await expect(
        testDb.database.transaction(async (tx) => {
          await tx.setRole("clinic_app")
          await tx.setLocal("app.clinic_id", CLINIC_A)
          await tx.orm.insert(appointments).values({
            id: APPT_TEMP_1,
            clinicId: CLINIC_A,
            patientId: PATIENT_A,
            providerId: PROVIDER_A1,
            serviceId: SERVICE_A,
            branchId: BRANCH_A1,
            roomId: null,
            startsAt: T1200,
            endsAt: T1230,
            status: "booked",
            source: "phone",
            bookingCode: `BADFK000000${index}`,
            ...override,
          })
        }),
      ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23503")
    }
  })

  it("rejects equal appointment bounds and invalid booking code (23514) and duplicate booking code in clinic A (23505)", async () => {
    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(appointments).values({
          id: APPT_TEMP_1,
          clinicId: CLINIC_A,
          patientId: PATIENT_A,
          providerId: PROVIDER_A1,
          serviceId: SERVICE_A,
          branchId: BRANCH_A1,
          startsAt: T1200,
          endsAt: T1200,
          status: "booked",
          source: "phone",
          bookingCode: "VALIDCODE123",
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23514")

    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(appointments).values({
          id: APPT_TEMP_1,
          clinicId: CLINIC_A,
          patientId: PATIENT_A,
          providerId: PROVIDER_A1,
          serviceId: SERVICE_A,
          branchId: BRANCH_A1,
          startsAt: T1200,
          endsAt: T1230,
          status: "booked",
          source: "phone",
          bookingCode: "badcode",
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23514")

    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(appointments).values({
          id: APPT_TEMP_1,
          clinicId: CLINIC_A,
          patientId: PATIENT_A,
          providerId: PROVIDER_A1,
          serviceId: SERVICE_A,
          branchId: BRANCH_A1,
          startsAt: T1200,
          endsAt: T1230,
          status: "booked",
          source: "phone",
          bookingCode: "BOOKING00001",
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23505")
  })

  it("enforces schedule constraints including 24:00 end acceptance and 24:00 start / weekday 0 / slot_min 7 / second-level rejection", async () => {
    try {
      await testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        const inserted = await tx.orm
          .insert(schedules)
          .values({
            id: SCHEDULE_END_24,
            clinicId: CLINIC_A,
            providerId: PROVIDER_A1,
            branchId: BRANCH_A1,
            weekday: 2,
            startTime: "18:00",
            endTime: "24:00",
            slotMin: 15,
          })
          .returning()
        expect(inserted[0]?.endTime).toBe("24:00:00")
      })
    } finally {
      await testDb.admin.query("DELETE FROM public.schedules WHERE id = $1", [
        SCHEDULE_END_24,
      ])
    }

    const badSchedules = [
      { weekday: 0, startTime: "09:00", endTime: "12:00", slotMin: 15 },
      { weekday: 3, startTime: "09:00", endTime: "12:00", slotMin: 7 },
      { weekday: 3, startTime: "09:00:15", endTime: "12:00", slotMin: 15 },
      { weekday: 3, startTime: "24:00", endTime: "24:00", slotMin: 15 },
    ]

    for (const bad of badSchedules) {
      await expect(
        testDb.database.transaction(async (tx) => {
          await tx.setRole("clinic_app")
          await tx.setLocal("app.clinic_id", CLINIC_A)
          await tx.orm.insert(schedules).values({
            id: SCHEDULE_BAD,
            clinicId: CLINIC_A,
            providerId: PROVIDER_A1,
            branchId: BRANCH_A1,
            ...bad,
          })
        }),
      ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23514")
    }
  })

  it("enforces schedule_exceptions time rules (23514) and unique off/extra slots (23505)", async () => {
    try {
      await testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(scheduleExceptions).values([
          {
            id: EXCEPTION_EXTRA_1,
            clinicId: CLINIC_A,
            providerId: PROVIDER_A1,
            branchId: BRANCH_A1,
            date: "2026-12-24",
            kind: "extra",
            startTime: "18:00",
            endTime: "20:00",
          },
          {
            id: EXCEPTION_EXTRA_2,
            clinicId: CLINIC_A,
            providerId: PROVIDER_A1,
            branchId: BRANCH_A1,
            date: "2026-12-24",
            kind: "extra",
            startTime: "20:00",
            endTime: "22:00",
          },
        ])
      })

      await expect(
        testDb.database.transaction(async (tx) => {
          await tx.setRole("clinic_app")
          await tx.setLocal("app.clinic_id", CLINIC_A)
          await tx.orm.insert(scheduleExceptions).values({
            id: EXCEPTION_DUP,
            clinicId: CLINIC_A,
            providerId: PROVIDER_A1,
            branchId: BRANCH_A1,
            date: "2026-12-23",
            kind: "off",
          })
        }),
      ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23505")

      await expect(
        testDb.database.transaction(async (tx) => {
          await tx.setRole("clinic_app")
          await tx.setLocal("app.clinic_id", CLINIC_A)
          await tx.orm.insert(scheduleExceptions).values({
            id: EXCEPTION_DUP,
            clinicId: CLINIC_A,
            providerId: PROVIDER_A1,
            branchId: BRANCH_A1,
            date: "2026-12-24",
            kind: "extra",
            startTime: "18:00",
            endTime: "19:00",
          })
        }),
      ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23505")
    } finally {
      await testDb.admin.query(
        "DELETE FROM public.schedule_exceptions WHERE id = ANY($1::uuid[])",
        [[EXCEPTION_EXTRA_1, EXCEPTION_EXTRA_2]],
      )
    }

    const badExceptions: Array<
      Partial<typeof scheduleExceptions.$inferInsert>
    > = [
      { kind: "off", startTime: "09:00", endTime: "10:00" },
      { kind: "extra", startTime: "09:00", endTime: null },
      { kind: "extra", startTime: null, endTime: "10:00" },
    ]

    for (const bad of badExceptions) {
      await expect(
        testDb.database.transaction(async (tx) => {
          await tx.setRole("clinic_app")
          await tx.setLocal("app.clinic_id", CLINIC_A)
          await tx.orm.insert(scheduleExceptions).values({
            id: EXCEPTION_BAD,
            clinicId: CLINIC_A,
            providerId: PROVIDER_A1,
            branchId: BRANCH_A1,
            date: "2026-12-25",
            kind: bad.kind ?? "off",
            startTime: bad.startTime ?? null,
            endTime: bad.endTime ?? null,
          })
        }),
      ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23514")
    }
  })

  it("enforces concurrent provider and room GiST exclusion across two physical backend PIDs in PostgreSQL CI", async () => {
    if (testDb.mode !== "postgres") {
      return
    }

    async function runConcurrentRace(options: {
      provider1: string
      provider2: string
      room1: string | null
      room2: string | null
      expectedConstraint: string
      code1: string
      code2: string
    }): Promise<void> {
      const createDeferred = () => {
        let resolve = () => {}
        const promise = new Promise<void>((res) => {
          resolve = res
        })
        return { promise, resolve }
      }
      const firstInserted = createDeferred()
      const secondDispatched = createDeferred()
      const allowFirstCommit = createDeferred()
      let pid1 = 0
      let pid2 = 0

      try {
        const txn1 = testDb.database.transaction(async (tx) => {
          await tx.setRole("clinic_app")
          await tx.setLocal("app.clinic_id", CLINIC_A)
          const pidRow = await tx.query<{ pid: number }>(
            "SELECT pg_backend_pid() AS pid",
          )
          pid1 = pidRow.rows[0]?.pid ?? 0
          await tx.orm.insert(appointments).values({
            id: APPT_TEMP_1,
            clinicId: CLINIC_A,
            patientId: PATIENT_A,
            providerId: options.provider1,
            serviceId: SERVICE_A,
            branchId: BRANCH_A1,
            roomId: options.room1,
            startsAt: T1200,
            endsAt: T1230,
            status: "booked",
            source: "phone",
            bookingCode: options.code1,
          })
          firstInserted.resolve()
          await allowFirstCommit.promise
        })

        await firstInserted.promise

        const txn2 = testDb.database.transaction(async (tx) => {
          await tx.setRole("clinic_app")
          await tx.setLocal("app.clinic_id", CLINIC_A)
          const pidRow = await tx.query<{ pid: number }>(
            "SELECT pg_backend_pid() AS pid",
          )
          pid2 = pidRow.rows[0]?.pid ?? 0
          expect(pid2).not.toBe(pid1)
          const insertPromise = tx.orm.insert(appointments).values({
            id: APPT_TEMP_2,
            clinicId: CLINIC_A,
            patientId: PATIENT_A,
            providerId: options.provider2,
            serviceId: SERVICE_A,
            branchId: BRANCH_A1,
            roomId: options.room2,
            startsAt: T1215,
            endsAt: T1245,
            status: "booked",
            source: "phone",
            bookingCode: options.code2,
          })
          secondDispatched.resolve()
          await insertPromise
        })

        await secondDispatched.promise
        allowFirstCommit.resolve()

        const [res1, res2] = await Promise.allSettled([txn1, txn2])
        expect(res1.status).toBe("fulfilled")
        expect(res2.status).toBe("rejected")
        if (res2.status === "rejected") {
          expect(getSqlState(res2.reason)).toBe("23P01")
          expect(getConstraintName(res2.reason)).toBe(
            options.expectedConstraint,
          )
        }
      } finally {
        await testDb.admin.query(
          "DELETE FROM public.appointments WHERE id = ANY($1::uuid[])",
          [[APPT_TEMP_1, APPT_TEMP_2]],
        )
      }
    }

    await runConcurrentRace({
      provider1: PROVIDER_A1,
      provider2: PROVIDER_A1,
      room1: null,
      room2: null,
      expectedConstraint: "appointments_provider_time_excl",
      code1: "RACECODE0001",
      code2: "RACECODE0002",
    })

    await runConcurrentRace({
      provider1: PROVIDER_A1,
      provider2: PROVIDER_A2,
      room1: ROOM_A1,
      room2: ROOM_A1,
      expectedConstraint: "appointments_room_time_excl",
      code1: "RACECODE0003",
      code2: "RACECODE0004",
    })

    // Control: touching endpoints commit both
    try {
      await Promise.all([
        testDb.database.transaction(async (tx) => {
          await tx.setRole("clinic_app")
          await tx.setLocal("app.clinic_id", CLINIC_A)
          await tx.orm.insert(appointments).values({
            id: APPT_TEMP_3,
            clinicId: CLINIC_A,
            patientId: PATIENT_A,
            providerId: PROVIDER_A1,
            serviceId: SERVICE_A,
            branchId: BRANCH_A1,
            roomId: ROOM_A1,
            startsAt: T1300,
            endsAt: T1400,
            status: "booked",
            source: "phone",
            bookingCode: "RACECODE0005",
          })
        }),
        testDb.database.transaction(async (tx) => {
          await tx.setRole("clinic_app")
          await tx.setLocal("app.clinic_id", CLINIC_A)
          await tx.orm.insert(appointments).values({
            id: APPT_TEMP_4,
            clinicId: CLINIC_A,
            patientId: PATIENT_A,
            providerId: PROVIDER_A1,
            serviceId: SERVICE_A,
            branchId: BRANCH_A1,
            roomId: ROOM_A1,
            startsAt: T1400,
            endsAt: T1430,
            status: "booked",
            source: "phone",
            bookingCode: "RACECODE0006",
          })
        }),
      ])
      await testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        const count = await tx.orm
          .select()
          .from(appointments)
          .where(eq(appointments.startsAt, T1300))
        expect(count).toHaveLength(1)
      })
    } finally {
      await testDb.admin.query(
        "DELETE FROM public.appointments WHERE id = ANY($1::uuid[])",
        [[APPT_TEMP_3, APPT_TEMP_4]],
      )
    }
  }, 15000)
})
