import { branches, clinics, rooms } from "@clinic-os/db/schema/locations"
import { outboundMessages } from "@clinic-os/db/schema/outbound-messages"
import { patients } from "@clinic-os/db/schema/patients"
import { appointments, schedules } from "@clinic-os/db/schema/scheduling"
import { services } from "@clinic-os/db/schema/services"
import { memberships, providers, users } from "@clinic-os/db/schema/staff"
import { createTestDatabase, type TestDatabase } from "@clinic-os/db/test"
import type { Id, Instant, Mobile } from "@clinic-os/shared/base"
import { and, eq } from "drizzle-orm"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { withTenant } from "../../lib/tenancy.ts"
import { preferencesRepository } from "../messaging/preferences-repo.ts"
import {
  type AppointmentDepositState,
  createAppointmentsService,
} from "./service.ts"

const CLINIC = "018f0f0f-0000-7000-8000-0000000d0001" as Id
const USER_SEC = "018f0f0f-0000-7000-8000-0000000d0101" as Id
const USER_DOC = "018f0f0f-0000-7000-8000-0000000d0102" as Id
const MEM_SEC = "018f0f0f-0000-7000-8000-0000000d0201" as Id
const MEM_DOC = "018f0f0f-0000-7000-8000-0000000d0202" as Id
const PROV = "018f0f0f-0000-7000-8000-0000000d0301" as Id
const BRANCH = "018f0f0f-0000-7000-8000-0000000d0401" as Id
const ROOM = "018f0f0f-0000-7000-8000-0000000d0501" as Id
const SERVICE = "018f0f0f-0000-7000-8000-0000000d0601" as Id
const PATIENT = "018f0f0f-0000-7000-8000-0000000d0801" as Id
const PHONE = "+201000000901" as Mobile

const NOW = new Date("2026-06-01T08:00:00.000Z")

let seq = 900
const nextId = () =>
  `018f0f0f-0000-7000-8000-00000009${String(++seq).padStart(4, "0")}` as Id

describe("staff appointment reminder hooks", () => {
  let db: TestDatabase

  const inSec = <T>(fn: Parameters<typeof withTenant<T>>[3]): Promise<T> =>
    withTenant(db.database, CLINIC, USER_SEC, fn)

  const seedAppt = async (opts: {
    source?: "online" | "phone" | "walk_in"
    status?: "booked" | "confirmed"
    startsAt: Instant
    endsAt: Instant
  }): Promise<Id> => {
    const id = nextId()
    await inSec(async (scope) => {
      await scope.orm.insert(appointments).values({
        id,
        clinicId: CLINIC,
        patientId: PATIENT,
        providerId: PROV,
        serviceId: SERVICE,
        branchId: BRANCH,
        roomId: ROOM,
        startsAt: opts.startsAt,
        endsAt: opts.endsAt,
        status: opts.status ?? "booked",
        source: opts.source ?? "phone",
        bookingCode: `RMND${id.slice(-8).toUpperCase()}`,
      })
    })
    return id
  }

  const listOutbound = (appointmentId: Id) =>
    inSec((scope) =>
      scope.orm
        .select()
        .from(outboundMessages)
        .where(
          and(
            eq(outboundMessages.clinicId, CLINIC),
            eq(outboundMessages.appointmentId, appointmentId),
          ),
        ),
    )

  beforeAll(async () => {
    db = await createTestDatabase()
    await db.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      await tx.orm.insert(users).values([
        { id: USER_SEC, name: "Sec", email: "rmnd-sec@example.test" },
        { id: USER_DOC, name: "Doc", email: "rmnd-doc@example.test" },
      ])
    })
    await db.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC)
      await tx.orm.insert(clinics).values({
        id: CLINIC,
        name: "عيادة المواعيد",
        slug: "rmnd-clinic",
        remindersEnabled: true,
        reminderChannel: "chat",
        smsFallback: true,
      })
      await tx.orm.insert(memberships).values([
        { id: MEM_SEC, clinicId: CLINIC, userId: USER_SEC, role: "secretary" },
        { id: MEM_DOC, clinicId: CLINIC, userId: USER_DOC, role: "doctor" },
      ])
      await tx.orm.insert(providers).values({
        id: PROV,
        clinicId: CLINIC,
        userId: USER_DOC,
        displayName: "Dr. Hook",
        specialtyCode: "general",
      })
      await tx.orm.insert(branches).values({
        id: BRANCH,
        clinicId: CLINIC,
        name: "Main",
      })
      await tx.orm.insert(rooms).values({
        id: ROOM,
        clinicId: CLINIC,
        branchId: BRANCH,
        name: "Room 1",
        kind: "consultation",
      })
      await tx.orm.insert(services).values({
        id: SERVICE,
        clinicId: CLINIC,
        nameAr: "كشف",
        kind: "consultation",
        durationMin: 30,
        pricePiastres: 10000,
      })
      await tx.orm.insert(schedules).values({
        id: nextId(),
        clinicId: CLINIC,
        providerId: PROV,
        branchId: BRANCH,
        weekday: 3, // Wednesday 2026-06-03
        startTime: "08:00",
        endTime: "18:00",
        slotMin: 15,
      })
      await tx.orm.insert(patients).values({
        id: PATIENT,
        clinicId: CLINIC,
        fullName: "Synthetic Patient",
        fullNameNormalized: "synthetic patient",
        sex: "unknown",
        phoneE164: PHONE,
      })
      await preferencesRepository.grantOptIn(
        { clinicId: CLINIC, orm: tx.orm },
        {
          id: nextId(),
          phoneE164: PHONE,
          verifiedAt: NOW.toISOString() as Instant,
        },
      )
    })
  })

  afterAll(async () => {
    await db?.close()
  })

  it("reconciles on approval, ignores unchanged note, reschedules, and soft-deletes on cancel", async () => {
    const svc = createAppointmentsService({ clock: () => NOW, newId: nextId })
    const id = await seedAppt({
      source: "phone",
      status: "booked",
      startsAt: "2026-06-03T07:00:00.000Z" as Instant,
      endsAt: "2026-06-03T07:30:00.000Z" as Instant,
    })

    // Confirm once -> creates 24h and 2h reminders
    await inSec((scope) =>
      svc.patch(scope, id, { action: "transition", status: "confirmed" }),
    )
    const afterConfirm = (await listOutbound(id)).filter(
      (r) => r.deletedAt === null,
    )
    expect(afterConfirm.map((r) => r.kind).sort()).toEqual([
      "reminder_24h",
      "reminder_2h",
    ])

    // No-op confirm does not duplicate
    await inSec((scope) =>
      svc.patch(scope, id, { action: "transition", status: "confirmed" }),
    )
    expect(
      (await listOutbound(id)).filter((r) => r.deletedAt === null),
    ).toHaveLength(2)

    // Note edit keeps pending reminders untouched
    await inSec((scope) =>
      svc.patch(scope, id, { action: "notes", notes: "ملاحظة" }),
    )
    expect(
      (await listOutbound(id)).filter((r) => r.deletedAt === null),
    ).toHaveLength(2)

    // Reschedule moves pending reminders to new slot
    await inSec((scope) =>
      svc.patch(scope, id, {
        action: "reschedule",
        startsAt: "2026-06-03T09:00:00.000Z" as Instant,
      }),
    )
    const afterMove = (await listOutbound(id)).filter(
      (r) => r.deletedAt === null,
    )
    expect(afterMove).toHaveLength(2)
    expect(
      afterMove.every((r) =>
        r.idempotencyKey.includes("2026-06-03T09:00:00.000Z"),
      ),
    ).toBe(true)

    // Cancel soft-deletes pending reminders
    await inSec((scope) =>
      svc.patch(scope, id, { action: "transition", status: "cancelled" }),
    )
    expect(
      (await listOutbound(id)).filter((r) => r.deletedAt === null),
    ).toHaveLength(0)
  })

  it("enforces online deposit guards and cancels pending deposit on cancellation", async () => {
    const states = new Map<Id, AppointmentDepositState>()
    const cancelledDeposits: Id[] = []
    const svc = createAppointmentsService({
      clock: () => NOW,
      newId: nextId,
      deposits: {
        getState: async (_scope, appointmentId) =>
          states.get(appointmentId) ?? "none",
        cancelPending: async (_scope, appointmentId) => {
          cancelledDeposits.push(appointmentId)
          states.set(appointmentId, "cancelled")
        },
      },
    })

    const pendingId = await seedAppt({
      source: "online",
      status: "booked",
      startsAt: "2026-06-03T10:00:00.000Z" as Instant,
      endsAt: "2026-06-03T10:30:00.000Z" as Instant,
    })
    states.set(pendingId, "pending")

    await expect(
      inSec((scope) =>
        svc.patch(scope, pendingId, {
          action: "transition",
          status: "confirmed",
        }),
      ),
    ).rejects.toThrow("CONFLICT")

    await inSec((scope) =>
      svc.patch(scope, pendingId, {
        action: "transition",
        status: "cancelled",
      }),
    )
    expect(cancelledDeposits).toEqual([pendingId])

    const paidId = await seedAppt({
      source: "online",
      status: "confirmed",
      startsAt: "2026-06-03T11:00:00.000Z" as Instant,
      endsAt: "2026-06-03T11:30:00.000Z" as Instant,
    })
    states.set(paidId, "paid")
    await expect(
      inSec((scope) =>
        svc.patch(scope, paidId, { action: "transition", status: "cancelled" }),
      ),
    ).rejects.toThrow("CONFLICT")
  })

  it("rolls back appointment mutation when reconciliation fails", async () => {
    const id = await seedAppt({
      source: "phone",
      status: "booked",
      startsAt: "2026-06-03T12:00:00.000Z" as Instant,
      endsAt: "2026-06-03T12:30:00.000Z" as Instant,
    })
    const svc = createAppointmentsService({
      clock: () => NOW,
      newId: nextId,
      reconcile: async () => {
        throw new Error("reconcile_boom")
      },
    })

    await expect(
      inSec((scope) =>
        svc.patch(scope, id, { action: "transition", status: "confirmed" }),
      ),
    ).rejects.toThrow("reconcile_boom")

    const [row] = await inSec((scope) =>
      scope.orm
        .select({ status: appointments.status })
        .from(appointments)
        .where(eq(appointments.id, id)),
    )
    expect(row?.status).toBe("booked")
  })
})
