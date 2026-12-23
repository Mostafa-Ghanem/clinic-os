import { branches, clinics, rooms } from "@clinic-os/db/schema/locations"
import { patients } from "@clinic-os/db/schema/patients"
import { appointments, schedules } from "@clinic-os/db/schema/scheduling"
import { services } from "@clinic-os/db/schema/services"
import { memberships, providers, users } from "@clinic-os/db/schema/staff"
import { createTestDatabase, type TestDatabase } from "@clinic-os/db/test"
import { and, eq } from "drizzle-orm"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import type { AppError } from "../../lib/http.ts"
import { withTenant } from "../../lib/tenancy.ts"
import * as mutationRepo from "./mutation-repo.ts"
import { createAppointmentsService } from "./service.ts"

const CLINIC_A = "018f0f0f-0000-7000-8000-00000000c001"
const USER_SEC = "018f0f0f-0000-7000-8000-00000000c101"
const USER_DOC = "018f0f0f-0000-7000-8000-00000000c102"
const MEM_SEC = "018f0f0f-0000-7000-8000-00000000c201"
const MEM_DOC = "018f0f0f-0000-7000-8000-00000000c202"
const PROV_A = "018f0f0f-0000-7000-8000-00000000c301"
const BRANCH_A = "018f0f0f-0000-7000-8000-00000000c401"
const ROOM_A = "018f0f0f-0000-7000-8000-00000000c501"
const SERVICE_A = "018f0f0f-0000-7000-8000-00000000c601"
const SCHED_WED = "018f0f0f-0000-7000-8000-00000000c701"
const SCHED_THU = "018f0f0f-0000-7000-8000-00000000c702"
const PATIENT_A = "018f0f0f-0000-7000-8000-00000000c801"
const APPT_FUTURE = "018f0f0f-0000-7000-8000-00000000c901"
const APPT_NOSHOW = "018f0f0f-0000-7000-8000-00000000c902"

const email = (local: string) =>
  `${local}${String.fromCharCode(64)}example.test`

function makeIdGenerator(prefix = "018f0f0f-0000-7000-8000-") {
  let n = 0x1000
  return () => {
    n += 1
    return `${prefix}${n.toString(16).padStart(12, "0")}`
  }
}

describe("appointments service atomic lifecycle", () => {
  let testDb: TestDatabase

  beforeAll(async () => {
    testDb = await createTestDatabase()

    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      await tx.orm.insert(users).values([
        { id: USER_SEC, name: "س. أ", email: email("svc-sec") },
        { id: USER_DOC, name: "د. أ", email: email("svc-doc") },
      ])
    })

    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_A)
      await tx.orm.insert(clinics).values({
        id: CLINIC_A,
        name: "عيادة الخدمة",
        slug: "clinic-svc",
      })
      await tx.orm.insert(memberships).values([
        {
          id: MEM_SEC,
          clinicId: CLINIC_A,
          userId: USER_SEC,
          role: "secretary",
        },
        { id: MEM_DOC, clinicId: CLINIC_A, userId: USER_DOC, role: "doctor" },
      ])
      await tx.orm.insert(providers).values({
        id: PROV_A,
        clinicId: CLINIC_A,
        userId: USER_DOC,
        displayName: "د. أ",
      })
      await tx.orm.insert(branches).values({
        id: BRANCH_A,
        clinicId: CLINIC_A,
        name: "فرع أ",
      })
      await tx.orm.insert(rooms).values({
        id: ROOM_A,
        clinicId: CLINIC_A,
        branchId: BRANCH_A,
        name: "غرفة أ",
        kind: "consultation",
      })
      await tx.orm.insert(services).values({
        id: SERVICE_A,
        clinicId: CLINIC_A,
        nameAr: "كشف",
        nameEn: "Consult",
        kind: "consultation",
        durationMin: 30,
        pricePiastres: 10000,
      })
      await tx.orm.insert(schedules).values([
        {
          id: SCHED_WED,
          clinicId: CLINIC_A,
          providerId: PROV_A,
          branchId: BRANCH_A,
          weekday: 3,
          startTime: "09:00",
          endTime: "11:00",
          slotMin: 15,
        },
        {
          id: SCHED_THU,
          clinicId: CLINIC_A,
          providerId: PROV_A,
          branchId: BRANCH_A,
          weekday: 4,
          startTime: "09:00",
          endTime: "11:00",
          slotMin: 15,
        },
      ])
      await tx.orm.insert(patients).values({
        id: PATIENT_A,
        clinicId: CLINIC_A,
        fullName: "مريض تجريبي",
        fullNameNormalized: "مريض تجريبي",
        sex: "unknown",
      })
      await tx.orm.insert(appointments).values([
        {
          id: APPT_FUTURE,
          clinicId: CLINIC_A,
          patientId: PATIENT_A,
          providerId: PROV_A,
          serviceId: SERVICE_A,
          branchId: BRANCH_A,
          roomId: null,
          startsAt: "2026-01-08T07:00:00.000Z",
          endsAt: "2026-01-08T07:30:00.000Z",
          status: "booked",
          source: "phone",
          bookingCode: "FUTURE000001",
        },
        {
          id: APPT_NOSHOW,
          clinicId: CLINIC_A,
          patientId: PATIENT_A,
          providerId: PROV_A,
          serviceId: SERVICE_A,
          branchId: BRANCH_A,
          roomId: null,
          startsAt: "2026-01-08T08:00:00.000Z",
          endsAt: "2026-01-08T08:30:00.000Z",
          status: "booked",
          source: "phone",
          bookingCode: "NOSHOW000001",
        },
      ])
    })
  })

  afterAll(async () => {
    await testDb.close()
  })

  it("creates, reschedules, updates notes, and transitions through done with exact counts", async () => {
    let nowIso = "2026-01-07T06:00:00.000Z"
    const svc = createAppointmentsService({
      clock: () => new Date(nowIso),
      newId: makeIdGenerator(),
      bookingCode: () => "ABCD0123EF45",
    })

    const created = await withTenant(
      testDb.database,
      CLINIC_A,
      USER_SEC,
      (scope) =>
        svc.create(scope, {
          patientId: PATIENT_A,
          providerId: PROV_A,
          branchId: BRANCH_A,
          serviceId: SERVICE_A,
          roomId: ROOM_A,
          startsAt: "2026-01-07T07:00:00.000Z",
          source: "phone",
          notes: "ملاحظة أولى",
        }),
    )
    expect(created.endsAt).toBe("2026-01-07T07:30:00.000Z")
    expect(created.bookingCode).toBe("ABCD0123EF45")
    expect(created.status).toBe("booked")

    // Off-grid 07:05 -> 409; occupied 07:00 -> 409; past -> 400
    await expect(
      withTenant(testDb.database, CLINIC_A, USER_SEC, (scope) =>
        svc.create(scope, {
          patientId: PATIENT_A,
          providerId: PROV_A,
          branchId: BRANCH_A,
          serviceId: SERVICE_A,
          roomId: null,
          startsAt: "2026-01-07T07:05:00.000Z",
          source: "phone",
          notes: null,
        }),
      ),
    ).rejects.toMatchObject({ status: 409 } satisfies Partial<AppError>)

    await expect(
      withTenant(testDb.database, CLINIC_A, USER_SEC, (scope) =>
        svc.create(scope, {
          patientId: PATIENT_A,
          providerId: PROV_A,
          branchId: BRANCH_A,
          serviceId: SERVICE_A,
          roomId: null,
          startsAt: "2026-01-07T07:00:00.000Z",
          source: "phone",
          notes: null,
        }),
      ),
    ).rejects.toMatchObject({ status: 409 } satisfies Partial<AppError>)

    await expect(
      withTenant(testDb.database, CLINIC_A, USER_SEC, (scope) =>
        svc.create(scope, {
          patientId: PATIENT_A,
          providerId: PROV_A,
          branchId: BRANCH_A,
          serviceId: SERVICE_A,
          roomId: null,
          startsAt: "2026-01-07T05:30:00.000Z",
          source: "phone",
          notes: null,
        }),
      ),
    ).rejects.toMatchObject({
      status: 400,
      details: [{ path: "body.startsAt", code: "invalid_value" }],
    } satisfies Partial<AppError>)

    // Reschedule to 07:30 -> ends 08:00 (audit 2, event still 1)
    const rescheduled = await withTenant(
      testDb.database,
      CLINIC_A,
      USER_SEC,
      (scope) =>
        svc.patch(scope, created.id, {
          action: "reschedule",
          startsAt: "2026-01-07T07:30:00.000Z",
        }),
    )
    expect(rescheduled.endsAt).toBe("2026-01-07T08:00:00.000Z")

    // Clear notes -> audit 3
    const clearedNotes = await withTenant(
      testDb.database,
      CLINIC_A,
      USER_SEC,
      (scope) => svc.patch(scope, created.id, { action: "notes", notes: null }),
    )
    expect(clearedNotes.notes).toBeNull()

    // Transition arrived + repeated arrived no-op
    nowIso = "2026-01-07T07:25:00.000Z"
    const arrived = await withTenant(
      testDb.database,
      CLINIC_A,
      USER_SEC,
      (scope) =>
        svc.patch(scope, created.id, {
          action: "transition",
          status: "arrived",
        }),
    )
    expect(arrived.status).toBe("arrived")

    const repeated = await withTenant(
      testDb.database,
      CLINIC_A,
      USER_SEC,
      (scope) =>
        svc.patch(scope, created.id, {
          action: "transition",
          status: "arrived",
        }),
    )
    expect(repeated.status).toBe("arrived")

    // in_room then done at exact clocks
    nowIso = "2026-01-07T07:30:00.000Z"
    await withTenant(testDb.database, CLINIC_A, USER_DOC, (scope) =>
      svc.patch(scope, created.id, {
        action: "transition",
        status: "in_room",
      }),
    )
    nowIso = "2026-01-07T07:55:00.000Z"
    const done = await withTenant(
      testDb.database,
      CLINIC_A,
      USER_DOC,
      (scope) =>
        svc.patch(scope, created.id, { action: "transition", status: "done" }),
    )
    expect(done.status).toBe("done")

    // done -> booked -> 409
    await expect(
      withTenant(testDb.database, CLINIC_A, USER_SEC, (scope) =>
        svc.patch(scope, created.id, {
          action: "transition",
          status: "booked",
        }),
      ),
    ).rejects.toMatchObject({ status: 409 } satisfies Partial<AppError>)

    const events = await testDb.admin.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM public.appointment_events WHERE clinic_id = $1 AND appointment_id = $2",
      [CLINIC_A, created.id],
    )
    expect(events.rows[0]?.count).toBe("4")

    const audits = await testDb.admin.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM public.audit_log WHERE clinic_id = $1 AND entity_id = $2",
      [CLINIC_A, created.id],
    )
    expect(audits.rows[0]?.count).toBe("6")

    const queue = await testDb.admin.query<{
      position: number
      called_at: string
      entered_at: string
      left_at: string
    }>(
      "SELECT position, called_at::text, entered_at::text, left_at::text FROM public.queue_entries WHERE clinic_id = $1 AND appointment_id = $2",
      [CLINIC_A, created.id],
    )
    expect(queue.rows[0]?.position).toBe(1)
    expect(new Date(queue.rows[0]?.called_at ?? "").toISOString()).toBe(
      "2026-01-07T07:30:00.000Z",
    )
    expect(new Date(queue.rows[0]?.left_at ?? "").toISOString()).toBe(
      "2026-01-07T07:55:00.000Z",
    )
  })

  it("blocks early arrived (Jan 8 at Jan 7) and enforces no_show at endsAt boundary", async () => {
    let nowIso = "2026-01-07T06:00:00.000Z"
    const svc = createAppointmentsService({
      clock: () => new Date(nowIso),
      newId: makeIdGenerator("018f0f0f-0002-7000-8000-"),
    })

    await expect(
      withTenant(testDb.database, CLINIC_A, USER_SEC, (scope) =>
        svc.patch(scope, APPT_FUTURE, {
          action: "transition",
          status: "arrived",
        }),
      ),
    ).rejects.toMatchObject({ status: 409 } satisfies Partial<AppError>)

    nowIso = "2026-01-08T08:29:59.999Z"
    await expect(
      withTenant(testDb.database, CLINIC_A, USER_SEC, (scope) =>
        svc.patch(scope, APPT_NOSHOW, {
          action: "transition",
          status: "no_show",
        }),
      ),
    ).rejects.toMatchObject({ status: 409 } satisfies Partial<AppError>)

    nowIso = "2026-01-08T08:30:00.000Z"
    const marked = await withTenant(
      testDb.database,
      CLINIC_A,
      USER_SEC,
      (scope) =>
        svc.patch(scope, APPT_NOSHOW, {
          action: "transition",
          status: "no_show",
        }),
    )
    expect(marked.status).toBe("no_show")
  })

  it("rolls back status, events, and queue on injected failure and distinguishes constraint names", async () => {
    const svc = createAppointmentsService({
      clock: () => new Date("2026-01-08T06:00:00.000Z"),
      newId: makeIdGenerator("018f0f0f-0003-7000-8000-"),
    })

    const spy = vi
      .spyOn(mutationRepo, "appendAudit")
      .mockRejectedValueOnce(new Error("injected audit failure"))

    await expect(
      withTenant(testDb.database, CLINIC_A, USER_SEC, (scope) =>
        svc.patch(scope, APPT_FUTURE, {
          action: "transition",
          status: "arrived",
        }),
      ),
    ).rejects.toThrow("injected audit failure")
    spy.mockRestore()

    const [appt] = await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_A)
      return tx.orm
        .select({ status: appointments.status })
        .from(appointments)
        .where(
          and(
            eq(appointments.clinicId, CLINIC_A),
            eq(appointments.id, APPT_FUTURE),
          ),
        )
    })
    expect(appt?.status).toBe("booked")

    const qRows = await testDb.admin.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM public.queue_entries WHERE clinic_id = $1 AND appointment_id = $2",
      [CLINIC_A, APPT_FUTURE],
    )
    expect(qRows.rows[0]?.count).toBe("0")

    const evRows = await testDb.admin.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM public.appointment_events WHERE clinic_id = $1 AND appointment_id = $2",
      [CLINIC_A, APPT_FUTURE],
    )
    expect(evRows.rows[0]?.count).toBe("0")

    const auditRows = await testDb.admin.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM public.audit_log WHERE clinic_id = $1 AND entity_id = $2",
      [CLINIC_A, APPT_FUTURE],
    )
    expect(auditRows.rows[0]?.count).toBe("0")

    // Unrelated 23505 stays 500
    const uniqSpy = vi.spyOn(mutationRepo, "appendAudit").mockRejectedValueOnce(
      Object.assign(new Error("unrelated"), {
        code: "23505",
        constraint: "other_uq",
      }),
    )
    await expect(
      withTenant(testDb.database, CLINIC_A, USER_SEC, (scope) =>
        svc.patch(scope, APPT_FUTURE, { action: "notes", notes: "test" }),
      ),
    ).rejects.toThrow("unrelated")
    uniqSpy.mockRestore()
  })

  it("rolls back created booking on audit failure and maps 23P01/23505 constraints to 409", async () => {
    const svc = createAppointmentsService({
      clock: () => new Date("2026-01-07T06:00:00.000Z"),
      newId: makeIdGenerator("018f0f0f-0004-7000-8000-"),
      bookingCode: () => "ROLLBACK0001",
    })

    const auditSpy = vi
      .spyOn(mutationRepo, "appendAudit")
      .mockRejectedValueOnce(new Error("create audit failed"))

    await expect(
      withTenant(testDb.database, CLINIC_A, USER_SEC, (scope) =>
        svc.create(scope, {
          patientId: PATIENT_A,
          providerId: PROV_A,
          branchId: BRANCH_A,
          serviceId: SERVICE_A,
          roomId: null,
          startsAt: "2026-01-07T08:30:00.000Z",
          source: "phone",
          notes: null,
        }),
      ),
    ).rejects.toThrow("create audit failed")
    auditSpy.mockRestore()

    const persisted = await testDb.admin.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM public.appointments WHERE clinic_id = $1 AND booking_code = 'ROLLBACK0001'",
      [CLINIC_A],
    )
    expect(persisted.rows[0]?.count).toBe("0")

    const exclSpy = vi.spyOn(mutationRepo, "appendEvent").mockRejectedValueOnce(
      Object.assign(new Error("room excl"), {
        code: "23P01",
        constraint: "appointments_room_time_excl",
      }),
    )
    await expect(
      withTenant(testDb.database, CLINIC_A, USER_SEC, (scope) =>
        svc.create(scope, {
          patientId: PATIENT_A,
          providerId: PROV_A,
          branchId: BRANCH_A,
          serviceId: SERVICE_A,
          roomId: null,
          startsAt: "2026-01-07T08:30:00.000Z",
          source: "phone",
          notes: null,
        }),
      ),
    ).rejects.toMatchObject({ status: 409 } satisfies Partial<AppError>)
    exclSpy.mockRestore()

    const codeSpy = vi.spyOn(mutationRepo, "appendEvent").mockRejectedValueOnce(
      Object.assign(new Error("code uq"), {
        code: "23505",
        constraint: "appointments_clinic_id_booking_code_key",
      }),
    )
    await expect(
      withTenant(testDb.database, CLINIC_A, USER_SEC, (scope) =>
        svc.create(scope, {
          patientId: PATIENT_A,
          providerId: PROV_A,
          branchId: BRANCH_A,
          serviceId: SERVICE_A,
          roomId: null,
          startsAt: "2026-01-07T08:30:00.000Z",
          source: "phone",
          notes: null,
        }),
      ),
    ).rejects.toMatchObject({ status: 409 } satisfies Partial<AppError>)
    codeSpy.mockRestore()
  })
})
