import { branches, clinics, rooms } from "@clinic-os/db/schema/locations"
import { patients } from "@clinic-os/db/schema/patients"
import {
  appointments,
  scheduleExceptions,
  schedules,
} from "@clinic-os/db/schema/scheduling"
import { serviceProviders, services } from "@clinic-os/db/schema/services"
import { memberships, providers, users } from "@clinic-os/db/schema/staff"
import { createTestDatabase, type TestDatabase } from "@clinic-os/db/test"
import { instantSchema } from "@clinic-os/shared/base"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import type { AppError } from "../../lib/http.ts"
import { withTenant } from "../../lib/tenancy.ts"
import {
  bookingOptions,
  getAppointment,
  insertAppointment,
  listDay,
  slotInputs,
} from "./repo.ts"

const CLINIC_A = "018f0f0f-0000-7000-8000-00000000a001"
const CLINIC_B = "018f0f0f-0000-7000-8000-00000000b001"

const USER_A_DOC1 = "018f0f0f-0000-7000-8000-00000000a101"
const USER_A_DOC2 = "018f0f0f-0000-7000-8000-00000000a102"
const USER_A_SEC = "018f0f0f-0000-7000-8000-00000000a103"
const USER_A_INACTIVE = "018f0f0f-0000-7000-8000-00000000a104"
const USER_B1 = "018f0f0f-0000-7000-8000-00000000b101"

const MEM_A_DOC1 = "018f0f0f-0000-7000-8000-00000000a201"
const MEM_A_DOC2 = "018f0f0f-0000-7000-8000-00000000a202"
const MEM_A_SEC = "018f0f0f-0000-7000-8000-00000000a203"
const MEM_A_INACTIVE = "018f0f0f-0000-7000-8000-00000000a204"
const MEM_B1 = "018f0f0f-0000-7000-8000-00000000b201"

const PROV_A1 = "018f0f0f-0000-7000-8000-00000000a301"
const PROV_A2 = "018f0f0f-0000-7000-8000-00000000a302"
const PROV_A_INACTIVE = "018f0f0f-0000-7000-8000-00000000a303"
const PROV_B1 = "018f0f0f-0000-7000-8000-00000000b301"

const BRANCH_A1 = "018f0f0f-0000-7000-8000-00000000a401"
const BRANCH_A2 = "018f0f0f-0000-7000-8000-00000000a402"
const BRANCH_A_DEL = "018f0f0f-0000-7000-8000-00000000a403"
const BRANCH_B1 = "018f0f0f-0000-7000-8000-00000000b401"

const ROOM_A1 = "018f0f0f-0000-7000-8000-00000000a501"
const ROOM_A2 = "018f0f0f-0000-7000-8000-00000000a502"
const ROOM_A_DEL_BRANCH = "018f0f0f-0000-7000-8000-00000000a503"

const SERVICE_A_OPEN = "018f0f0f-0000-7000-8000-00000000a601"
const SERVICE_A_LINKED = "018f0f0f-0000-7000-8000-00000000a602"
const SERVICE_A_DEL = "018f0f0f-0000-7000-8000-00000000a603"
const SERVICE_B1 = "018f0f0f-0000-7000-8000-00000000b601"

const LINK_A = "018f0f0f-0000-7000-8000-00000000a701"
const SCHED_A1 = "018f0f0f-0000-7000-8000-00000000a801"
const EXC_A1 = "018f0f0f-0000-7000-8000-00000000a802"

const PATIENT_A1 = "018f0f0f-0000-7000-8000-00000000a901"
const PATIENT_B1 = "018f0f0f-0000-7000-8000-00000000b901"

const APPT_PREV_OVERLAP = "018f0f0f-0000-7000-8000-00000000aa00"
const APPT_A_LOW = "018f0f0f-0000-7000-8000-00000000aa01"
const APPT_A_HIGH = "018f0f0f-0000-7000-8000-00000000aa02"
const APPT_A_OTHER_BRANCH = "018f0f0f-0000-7000-8000-00000000aa03"
const APPT_A_DONE = "018f0f0f-0000-7000-8000-00000000aa04"
const APPT_A_NEXT_DAY = "018f0f0f-0000-7000-8000-00000000aa05"
const APPT_A_INSERT = "018f0f0f-0000-7000-8000-00000000aa06"
const APPT_B1 = "018f0f0f-0000-7000-8000-00000000bb01"

const NOW = "2026-01-01T00:00:00.000Z"
const email = (local: string) =>
  `${local}${String.fromCharCode(64)}example.test`

describe("appointments tenant-scoped repository", () => {
  let testDb: TestDatabase

  beforeAll(async () => {
    testDb = await createTestDatabase()

    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      await tx.orm.insert(users).values([
        { id: USER_A_DOC1, name: "د. أ١", email: email("doc-a1") },
        { id: USER_A_DOC2, name: "د. أ٢", email: email("doc-a2") },
        { id: USER_A_SEC, name: "س. أ", email: email("sec-a") },
        { id: USER_A_INACTIVE, name: "د. موقوف", email: email("doc-off") },
        { id: USER_B1, name: "د. ب١", email: email("doc-b1") },
      ])
    })

    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_A)
      await tx.orm.insert(clinics).values({
        id: CLINIC_A,
        name: "عيادة أ",
        slug: "clinic-a",
      })
      await tx.orm.insert(memberships).values([
        {
          id: MEM_A_DOC1,
          clinicId: CLINIC_A,
          userId: USER_A_DOC1,
          role: "doctor",
        },
        {
          id: MEM_A_DOC2,
          clinicId: CLINIC_A,
          userId: USER_A_DOC2,
          role: "owner",
        },
        {
          id: MEM_A_SEC,
          clinicId: CLINIC_A,
          userId: USER_A_SEC,
          role: "secretary",
        },
        {
          id: MEM_A_INACTIVE,
          clinicId: CLINIC_A,
          userId: USER_A_INACTIVE,
          role: "doctor",
          active: false,
        },
      ])
      await tx.orm.insert(providers).values([
        {
          id: PROV_A1,
          clinicId: CLINIC_A,
          userId: USER_A_DOC1,
          displayName: "د. كريم",
        },
        {
          id: PROV_A2,
          clinicId: CLINIC_A,
          userId: USER_A_DOC2,
          displayName: "د. ليلى",
        },
        {
          id: PROV_A_INACTIVE,
          clinicId: CLINIC_A,
          userId: USER_A_INACTIVE,
          displayName: "د. موقوف",
        },
      ])
      await tx.orm.insert(branches).values([
        { id: BRANCH_A1, clinicId: CLINIC_A, name: "فرع ١" },
        { id: BRANCH_A2, clinicId: CLINIC_A, name: "فرع ٢" },
        {
          id: BRANCH_A_DEL,
          clinicId: CLINIC_A,
          name: "فرع محذوف",
          deletedAt: NOW,
        },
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
        {
          id: ROOM_A_DEL_BRANCH,
          clinicId: CLINIC_A,
          branchId: BRANCH_A_DEL,
          name: "غرفة فرع محذوف",
          kind: "consultation",
        },
      ])
      await tx.orm.insert(services).values([
        {
          id: SERVICE_A_OPEN,
          clinicId: CLINIC_A,
          nameAr: "كشف عام",
          nameEn: "General",
          kind: "consultation",
          durationMin: 30,
          pricePiastres: 20000,
          onlineVisible: false,
        },
        {
          id: SERVICE_A_LINKED,
          clinicId: CLINIC_A,
          nameAr: "كشف مخصص",
          nameEn: null,
          kind: "procedure",
          durationMin: 30,
          pricePiastres: 30000,
          onlineVisible: true,
        },
        {
          id: SERVICE_A_DEL,
          clinicId: CLINIC_A,
          nameAr: "خدمة محذوفة",
          nameEn: null,
          kind: "consultation",
          durationMin: 30,
          pricePiastres: 10000,
          deletedAt: NOW,
        },
      ])
      await tx.orm.insert(serviceProviders).values({
        id: LINK_A,
        clinicId: CLINIC_A,
        serviceId: SERVICE_A_LINKED,
        providerId: PROV_A2,
      })
      await tx.orm.insert(schedules).values({
        id: SCHED_A1,
        clinicId: CLINIC_A,
        providerId: PROV_A1,
        branchId: BRANCH_A1,
        weekday: 3,
        startTime: "18:00",
        endTime: "24:00",
        slotMin: 15,
      })
      await tx.orm.insert(scheduleExceptions).values({
        id: EXC_A1,
        clinicId: CLINIC_A,
        providerId: PROV_A1,
        branchId: BRANCH_A1,
        date: "2026-01-07",
        kind: "extra",
        startTime: "08:00",
        endTime: "10:00",
      })
      await tx.orm.insert(patients).values({
        id: PATIENT_A1,
        clinicId: CLINIC_A,
        fullName: "مريض تجريبي أ",
        fullNameNormalized: "مريض تجريبي ا",
        sex: "unknown",
      })
      await tx.orm.insert(appointments).values([
        {
          id: APPT_PREV_OVERLAP,
          clinicId: CLINIC_A,
          patientId: PATIENT_A1,
          providerId: PROV_A1,
          serviceId: SERVICE_A_OPEN,
          branchId: BRANCH_A1,
          roomId: ROOM_A1,
          startsAt: "2026-01-06T21:00:00.000Z",
          endsAt: "2026-01-06T22:15:00.000Z",
          status: "booked",
          source: "phone",
          bookingCode: "AAA000000000",
        },
        {
          id: APPT_A_HIGH,
          clinicId: CLINIC_A,
          patientId: PATIENT_A1,
          providerId: PROV_A1,
          serviceId: SERVICE_A_OPEN,
          branchId: BRANCH_A1,
          roomId: ROOM_A1,
          startsAt: "2026-01-06T22:15:00.000Z",
          endsAt: "2026-01-06T22:45:00.000Z",
          status: "confirmed",
          source: "phone",
          bookingCode: "AAA000000002",
        },
        {
          id: APPT_A_LOW,
          clinicId: CLINIC_A,
          patientId: PATIENT_A1,
          providerId: PROV_A2,
          serviceId: SERVICE_A_OPEN,
          branchId: BRANCH_A1,
          roomId: null,
          startsAt: "2026-01-06T22:15:00.000Z",
          endsAt: "2026-01-06T22:45:00.000Z",
          status: "booked",
          source: "walk_in",
          bookingCode: "AAA000000001",
        },
        {
          id: APPT_A_OTHER_BRANCH,
          clinicId: CLINIC_A,
          patientId: PATIENT_A1,
          providerId: PROV_A1,
          serviceId: SERVICE_A_OPEN,
          branchId: BRANCH_A2,
          roomId: ROOM_A2,
          startsAt: "2026-01-07T10:00:00.000Z",
          endsAt: "2026-01-07T10:30:00.000Z",
          status: "arrived",
          source: "phone",
          bookingCode: "AAA000000003",
        },
        {
          id: APPT_A_DONE,
          clinicId: CLINIC_A,
          patientId: PATIENT_A1,
          providerId: PROV_A1,
          serviceId: SERVICE_A_OPEN,
          branchId: BRANCH_A1,
          roomId: ROOM_A1,
          startsAt: "2026-01-07T11:00:00.000Z",
          endsAt: "2026-01-07T11:30:00.000Z",
          status: "done",
          source: "phone",
          bookingCode: "AAA000000004",
        },
        {
          id: APPT_A_NEXT_DAY,
          clinicId: CLINIC_A,
          patientId: PATIENT_A1,
          providerId: PROV_A1,
          serviceId: SERVICE_A_OPEN,
          branchId: BRANCH_A1,
          roomId: ROOM_A1,
          startsAt: "2026-01-07T22:00:00.000Z",
          endsAt: "2026-01-07T22:30:00.000Z",
          status: "booked",
          source: "phone",
          bookingCode: "AAA000000005",
        },
      ])
    })

    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_B)
      await tx.orm.insert(clinics).values({
        id: CLINIC_B,
        name: "عيادة ب",
        slug: "clinic-b",
      })
      await tx.orm.insert(memberships).values({
        id: MEM_B1,
        clinicId: CLINIC_B,
        userId: USER_B1,
        role: "doctor",
      })
      await tx.orm.insert(providers).values({
        id: PROV_B1,
        clinicId: CLINIC_B,
        userId: USER_B1,
        displayName: "د. ب",
      })
      await tx.orm.insert(branches).values({
        id: BRANCH_B1,
        clinicId: CLINIC_B,
        name: "فرع ب",
      })
      await tx.orm.insert(services).values({
        id: SERVICE_B1,
        clinicId: CLINIC_B,
        nameAr: "كشف ب",
        nameEn: null,
        kind: "consultation",
        durationMin: 30,
        pricePiastres: 10000,
      })
      await tx.orm.insert(patients).values({
        id: PATIENT_B1,
        clinicId: CLINIC_B,
        fullName: "مريض تجريبي ب",
        fullNameNormalized: "مريض تجريبي ب",
        sex: "unknown",
      })
      await tx.orm.insert(appointments).values({
        id: APPT_B1,
        clinicId: CLINIC_B,
        patientId: PATIENT_B1,
        providerId: PROV_B1,
        serviceId: SERVICE_B1,
        branchId: BRANCH_B1,
        roomId: null,
        startsAt: "2026-01-07T08:00:00.000Z",
        endsAt: "2026-01-07T08:30:00.000Z",
        status: "booked",
        source: "phone",
        bookingCode: "BBB000000001",
      })
    })
  })

  afterAll(async () => {
    await testDb.close()
  })

  it("lists Cairo day with tenant isolation, id tie-break, pagination, and UTC output", async () => {
    const page1 = await withTenant(
      testDb.database,
      CLINIC_A,
      USER_A_SEC,
      (scope) =>
        listDay(scope, {
          date: "2026-01-07",
          branchId: BRANCH_A1,
          page: 1,
          pageSize: 2,
        }),
    )

    expect(page1.total).toBe(3)
    expect(page1.data.map((r) => r.id)).toEqual([APPT_A_LOW, APPT_A_HIGH])
    expect(page1.data[0]?.patientName).toBe("مريض تجريبي أ")
    expect(instantSchema.safeParse(page1.data[0]?.startsAt).success).toBe(true)

    const filtered = await withTenant(
      testDb.database,
      CLINIC_A,
      USER_A_SEC,
      (scope) =>
        listDay(scope, {
          date: "2026-01-07",
          branchId: BRANCH_A1,
          providerId: PROV_A1,
          page: 1,
          pageSize: 2,
        }),
    )
    expect(filtered.total).toBe(2)
    expect(filtered.data.map((r) => r.id)).toEqual([APPT_A_HIGH, APPT_A_DONE])

    const emptyPage = await withTenant(
      testDb.database,
      CLINIC_A,
      USER_A_SEC,
      (scope) =>
        listDay(scope, {
          date: "2026-01-07",
          branchId: BRANCH_A1,
          providerId: PROV_A1,
          page: 2,
          pageSize: 2,
        }),
    )
    expect(emptyPage).toEqual({ data: [], page: 2, pageSize: 2, total: 2 })
  })

  it("gets active scoped appointment and hides cross-tenant rows", async () => {
    const found = await withTenant(
      testDb.database,
      CLINIC_A,
      USER_A_SEC,
      (scope) => getAppointment(scope, APPT_A_LOW),
    )
    expect(found?.id).toBe(APPT_A_LOW)

    const foreign = await withTenant(
      testDb.database,
      CLINIC_A,
      USER_A_SEC,
      (scope) => getAppointment(scope, APPT_B1),
    )
    expect(foreign).toBeUndefined()
  })

  it("returns scoped booking options excluding inactive/deleted and sets isSelf", async () => {
    const docOptions = await withTenant(
      testDb.database,
      CLINIC_A,
      USER_A_DOC1,
      (scope) => bookingOptions(scope),
    )
    expect(docOptions.branches.map((b) => b.id)).toEqual([BRANCH_A1, BRANCH_A2])
    expect(docOptions.rooms.map((r) => r.id)).toEqual([ROOM_A1, ROOM_A2])
    expect(docOptions.services.map((s) => s.id)).toEqual([
      SERVICE_A_OPEN,
      SERVICE_A_LINKED,
    ])
    expect(docOptions.providers).toEqual([
      { id: PROV_A1, name: "د. كريم", isSelf: true },
      { id: PROV_A2, name: "د. ليلى", isSelf: false },
    ])

    const secOptions = await withTenant(
      testDb.database,
      CLINIC_A,
      USER_A_SEC,
      (scope) => bookingOptions(scope),
    )
    expect(secOptions.providers.every((p) => !p.isSelf)).toBe(true)
  })

  it("returns slotInputs with 24:00 windows, cross-branch busy, overlap from prior day, and excludes done/reschedule", async () => {
    const inputs = await withTenant(
      testDb.database,
      CLINIC_A,
      USER_A_SEC,
      (scope) =>
        slotInputs(scope, {
          date: "2026-01-07",
          branchId: BRANCH_A1,
          providerId: PROV_A1,
          serviceId: SERVICE_A_OPEN,
          roomId: ROOM_A1,
          excludeAppointmentId: APPT_A_HIGH,
        }),
    )

    expect(inputs.durationMin).toBe(30)
    expect(inputs.weekly).toEqual([
      { weekday: 3, startTime: "18:00", endTime: "24:00", slotMin: 15 },
    ])
    expect(inputs.exceptions).toEqual([
      { kind: "extra", startTime: "08:00", endTime: "10:00" },
    ])
    expect(inputs.busy).toEqual(
      expect.arrayContaining([
        {
          startsAt: "2026-01-06T21:00:00.000Z",
          endsAt: "2026-01-06T22:15:00.000Z",
        },
        {
          startsAt: "2026-01-07T10:00:00.000Z",
          endsAt: "2026-01-07T10:30:00.000Z",
        },
      ]),
    )
    expect(inputs.busy).toHaveLength(2)
  })

  it("rejects ineligible provider for linked service (400) and wrong-scope/wrong-branch references (404)", async () => {
    await expect(
      withTenant(testDb.database, CLINIC_A, USER_A_SEC, (scope) =>
        slotInputs(scope, {
          date: "2026-01-07",
          branchId: BRANCH_A1,
          providerId: PROV_A1,
          serviceId: SERVICE_A_LINKED,
        }),
      ),
    ).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      status: 400,
      details: [{ path: "body.providerId", code: "provider_unavailable" }],
    } satisfies Partial<AppError>)

    await expect(
      withTenant(testDb.database, CLINIC_A, USER_A_SEC, (scope) =>
        slotInputs(scope, {
          date: "2026-01-07",
          branchId: BRANCH_A1,
          providerId: PROV_A1,
          serviceId: SERVICE_B1,
        }),
      ),
    ).rejects.toMatchObject({ status: 404 } satisfies Partial<AppError>)

    await expect(
      withTenant(testDb.database, CLINIC_A, USER_A_SEC, (scope) =>
        slotInputs(scope, {
          date: "2026-01-07",
          branchId: BRANCH_A1,
          providerId: PROV_A1,
          serviceId: SERVICE_A_OPEN,
          roomId: ROOM_A2,
        }),
      ),
    ).rejects.toMatchObject({ status: 404 } satisfies Partial<AppError>)
  })

  it("inserts scoped appointment and rejects foreign patient with 404", async () => {
    await expect(
      withTenant(testDb.database, CLINIC_A, USER_A_SEC, (scope) =>
        insertAppointment(scope, {
          id: APPT_A_INSERT,
          patientId: PATIENT_B1,
          providerId: PROV_A1,
          branchId: BRANCH_A1,
          serviceId: SERVICE_A_OPEN,
          roomId: ROOM_A1,
          startsAt: "2026-01-07T14:00:00.000Z",
          endsAt: "2026-01-07T14:30:00.000Z",
          status: "booked",
          source: "phone",
          bookingCode: "AAA000000099",
          notes: null,
          createdAt: NOW,
          updatedAt: NOW,
        }),
      ),
    ).rejects.toMatchObject({ status: 404 } satisfies Partial<AppError>)

    const created = await withTenant(
      testDb.database,
      CLINIC_A,
      USER_A_SEC,
      (scope) =>
        insertAppointment(scope, {
          id: APPT_A_INSERT,
          patientId: PATIENT_A1,
          providerId: PROV_A1,
          branchId: BRANCH_A1,
          serviceId: SERVICE_A_OPEN,
          roomId: ROOM_A1,
          startsAt: "2026-01-07T14:00:00.000Z",
          endsAt: "2026-01-07T14:30:00.000Z",
          status: "booked",
          source: "phone",
          bookingCode: "AAA000000099",
          notes: "ملاحظة",
          createdAt: NOW,
          updatedAt: NOW,
        }),
    )

    expect(created.id).toBe(APPT_A_INSERT)
    expect(created.patientName).toBe("مريض تجريبي أ")

    const persisted = await testDb.admin.query<{ id: string }>(
      "SELECT id FROM public.appointments WHERE clinic_id = $1 AND id = $2",
      [CLINIC_A, APPT_A_INSERT],
    )
    expect(persisted.rows).toEqual([{ id: APPT_A_INSERT }])
  })
})
