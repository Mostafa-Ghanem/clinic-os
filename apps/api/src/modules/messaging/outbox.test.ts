import { bookingPhoneChallenges } from "@clinic-os/db/schema/booking-phone-challenges"
import { branches, clinics } from "@clinic-os/db/schema/locations"
import { outboundMessages } from "@clinic-os/db/schema/outbound-messages"
import { patients } from "@clinic-os/db/schema/patients"
import { appointments } from "@clinic-os/db/schema/scheduling"
import { services } from "@clinic-os/db/schema/services"
import { memberships, providers, users } from "@clinic-os/db/schema/staff"
import { createTestDatabase, type TestDatabase } from "@clinic-os/db/test"
import type { Id, Instant, Mobile } from "@clinic-os/shared/base"
import { and, eq } from "drizzle-orm"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { outboxRepository } from "./outbox-repo.ts"
import {
  type ClinicMessagingSettings,
  reconcileAppointment,
  reconcileRepairPage,
} from "./outbox-service.ts"
import { preferencesRepository } from "./preferences-repo.ts"

const CLINIC = "018f0f0f-0000-7000-8000-00000000e001" as Id
const BRANCH = "018f0f0f-0000-7000-8000-00000000e002" as Id
const USER = "018f0f0f-0000-7000-8000-00000000e003" as Id
const PROVIDER = "018f0f0f-0000-7000-8000-00000000e004" as Id
const SERVICE = "018f0f0f-0000-7000-8000-00000000e005" as Id
const PATIENT = "018f0f0f-0000-7000-8000-00000000e006" as Id
const PHONE_A = "+201000000101" as Mobile
const PHONE_B = "+201000000102" as Mobile
const NOW = "2026-06-01T08:00:00.000Z" as Instant
const slot = (day: number, hour = 10) => {
  const start = new Date(Date.UTC(2026, 5, day, hour, 0, 0))
  const end = new Date(start.getTime() + 30 * 60_000)
  return {
    startsAt: start.toISOString() as Instant,
    endsAt: end.toISOString() as Instant,
  }
}
const ENABLED: ClinicMessagingSettings = {
  remindersEnabled: true,
  reminderChannel: "chat",
}
const DISABLED: ClinicMessagingSettings = {
  remindersEnabled: false,
  reminderChannel: "chat",
}

let seq = 100
const nextId = () =>
  `018f0f0f-0000-7000-8000-00000001${String(++seq).padStart(4, "0")}` as Id

const deps = {
  repository: outboxRepository,
  getPreference: preferencesRepository.read,
  newId: nextId,
}

describe("outbox reconciliation", () => {
  let db: TestDatabase

  const inClinic = <T>(
    fn: (
      orm: Parameters<typeof outboxRepository.loadAppointment>[0]["orm"],
    ) => Promise<T>,
  ) =>
    db.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC)
      return fn(tx.orm)
    })

  const createAppt = async (
    id: Id,
    opts: {
      source: "online" | "phone" | "walk_in"
      status: "booked" | "confirmed" | "cancelled"
      startsAt: Instant
      endsAt: Instant
    },
  ) =>
    inClinic(async (orm) => {
      await orm.insert(appointments).values({
        id,
        clinicId: CLINIC,
        patientId: PATIENT,
        providerId: PROVIDER,
        serviceId: SERVICE,
        branchId: BRANCH,
        startsAt: opts.startsAt,
        endsAt: opts.endsAt,
        status: opts.status,
        source: opts.source,
        bookingCode: `CODE${id.slice(-8).toUpperCase()}`,
      })
    })

  const allRows = (appointmentId: Id) =>
    inClinic((orm) =>
      orm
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
      await tx.orm
        .insert(users)
        .values({ id: USER, name: "Synthetic", email: "outbox@example.test" })
    })
    await inClinic(async (orm) => {
      await orm.insert(clinics).values({
        id: CLINIC,
        name: "Synthetic Clinic",
        slug: "outbox-clinic",
      })
      await orm.insert(memberships).values({
        id: nextId(),
        clinicId: CLINIC,
        userId: USER,
        role: "owner",
      })
      await orm.insert(branches).values({
        id: BRANCH,
        clinicId: CLINIC,
        name: "Main",
      })
      await orm.insert(providers).values({
        id: PROVIDER,
        clinicId: CLINIC,
        userId: USER,
        displayName: "Dr. Synthetic",
        specialtyCode: "general",
      })
      await orm.insert(services).values({
        id: SERVICE,
        clinicId: CLINIC,
        nameAr: "كشف",
        kind: "consultation",
        durationMin: 30,
        pricePiastres: 10000,
      })
      await orm.insert(patients).values({
        id: PATIENT,
        clinicId: CLINIC,
        fullName: "Synthetic Patient",
        fullNameNormalized: "synthetic patient",
        sex: "unknown",
        phoneE164: PHONE_A,
      })
      await preferencesRepository.grantOptIn(
        { clinicId: CLINIC, orm },
        { id: nextId(), phoneE164: PHONE_A, verifiedAt: NOW },
      )
    })
  })

  afterAll(async () => {
    await db?.close()
  })

  it("creates confirmation and reminders idempotently for online and staff bookings", async () => {
    const onlineId = nextId()
    const staffId = nextId()
    await createAppt(onlineId, {
      source: "online",
      status: "confirmed",
      ...slot(3, 10),
    })
    await createAppt(staffId, {
      source: "phone",
      status: "confirmed",
      ...slot(3, 11),
    })

    await inClinic(async (orm) => {
      const scope = { clinicId: CLINIC, orm }
      await reconcileAppointment(
        scope,
        {
          appointmentId: onlineId,
          now: NOW,
          settings: ENABLED,
          newlyConfirmed: true,
          verifiedBookingPhone: PHONE_A,
        },
        deps,
      )
      await reconcileAppointment(
        scope,
        { appointmentId: onlineId, now: NOW, settings: ENABLED },
        deps,
      )
      await reconcileAppointment(
        scope,
        { appointmentId: staffId, now: NOW, settings: ENABLED },
        deps,
      )
    })

    const onlineKinds = (await allRows(onlineId))
      .filter((r) => r.deletedAt === null)
      .map((r) => r.kind)
      .sort()
    expect(onlineKinds).toEqual([
      "booking_confirmation",
      "reminder_24h",
      "reminder_2h",
    ])
    const staffKinds = (await allRows(staffId))
      .filter((r) => r.deletedAt === null)
      .map((r) => r.kind)
      .sort()
    expect(staffKinds).toEqual(["reminder_24h", "reminder_2h"])
  })

  it("handles approval, note-only edit, A->B->A reschedule and never replays sent work", async () => {
    const id = nextId()
    const slotA = slot(4, 10)
    const slotB = slot(5, 10)
    await createAppt(id, { source: "phone", status: "booked", ...slotA })
    await inClinic((orm) =>
      reconcileAppointment(
        { clinicId: CLINIC, orm },
        { appointmentId: id, now: NOW, settings: ENABLED },
        deps,
      ),
    )
    expect(await allRows(id)).toHaveLength(0)

    await inClinic(async (orm) => {
      await orm
        .update(appointments)
        .set({ status: "confirmed", updatedAt: NOW })
        .where(eq(appointments.id, id))
      await reconcileAppointment(
        { clinicId: CLINIC, orm },
        { appointmentId: id, now: NOW, settings: ENABLED },
        deps,
      )
    })
    const initial = await allRows(id)
    expect(initial).toHaveLength(2)

    // Note-only edit changes nothing
    await inClinic(async (orm) => {
      await orm
        .update(appointments)
        .set({ notes: "Updated note", updatedAt: NOW })
        .where(eq(appointments.id, id))
      await reconcileAppointment(
        { clinicId: CLINIC, orm },
        { appointmentId: id, now: NOW, settings: ENABLED },
        deps,
      )
    })
    expect((await allRows(id)).map((r) => r.id).sort()).toEqual(
      initial.map((r) => r.id).sort(),
    )

    // Mark 24h reminder sent before moving A -> B -> A
    const r24 = initial.find((r) => r.kind === "reminder_24h")
    const r2 = initial.find((r) => r.kind === "reminder_2h")
    if (!r24 || !r2) throw new Error("Expected both reminder rows")
    await inClinic((orm) =>
      orm
        .update(outboundMessages)
        .set({ status: "sent", sentAt: NOW, updatedAt: NOW })
        .where(eq(outboundMessages.id, r24.id)),
    )

    // Move A -> B
    await inClinic(async (orm) => {
      await orm
        .update(appointments)
        .set({ startsAt: slotB.startsAt, endsAt: slotB.endsAt, updatedAt: NOW })
        .where(eq(appointments.id, id))
      await reconcileAppointment(
        { clinicId: CLINIC, orm },
        { appointmentId: id, now: NOW, settings: ENABLED },
        deps,
      )
    })
    const atB = await allRows(id)
    expect(atB.find((r) => r.id === r24.id)?.status).toBe("sent")
    expect(atB.find((r) => r.id === r2.id)?.deletedAt).not.toBeNull()

    // Move B -> A: unsent r2 is revived, sent r24 stays sent (never replayed)
    await inClinic(async (orm) => {
      await orm
        .update(appointments)
        .set({ startsAt: slotA.startsAt, endsAt: slotA.endsAt, updatedAt: NOW })
        .where(eq(appointments.id, id))
      await reconcileAppointment(
        { clinicId: CLINIC, orm },
        { appointmentId: id, now: NOW, settings: ENABLED },
        deps,
      )
    })
    const backAtA = await allRows(id)
    expect(backAtA.find((r) => r.id === r2.id)?.deletedAt).toBeNull()
    expect(backAtA.find((r) => r.id === r24.id)?.status).toBe("sent")
    expect(
      backAtA.filter(
        (r) => r.idempotencyKey === `${id}:${slotA.startsAt}:reminder_24h`,
      ),
    ).toHaveLength(1)
  })

  it("soft-deletes pending on cancel, disabled settings, or changed phone without consent", async () => {
    const id = nextId()
    await createAppt(id, {
      source: "online",
      status: "confirmed",
      ...slot(6, 10),
    })
    await inClinic((orm) =>
      reconcileAppointment(
        { clinicId: CLINIC, orm },
        { appointmentId: id, now: NOW, settings: ENABLED },
        deps,
      ),
    )
    expect(
      (await allRows(id)).filter((r) => r.deletedAt === null),
    ).toHaveLength(2)

    await inClinic((orm) =>
      reconcileAppointment(
        { clinicId: CLINIC, orm },
        { appointmentId: id, now: NOW, settings: DISABLED },
        deps,
      ),
    )
    expect(
      (await allRows(id)).filter((r) => r.deletedAt === null),
    ).toHaveLength(0)

    // Re-enable, then change patient phone to PHONE_B (no consent)
    await inClinic(async (orm) => {
      await reconcileAppointment(
        { clinicId: CLINIC, orm },
        { appointmentId: id, now: NOW, settings: ENABLED },
        deps,
      )
      await orm
        .update(patients)
        .set({ phoneE164: PHONE_B, updatedAt: NOW })
        .where(eq(patients.id, PATIENT))
      await reconcileAppointment(
        { clinicId: CLINIC, orm },
        { appointmentId: id, now: NOW, settings: ENABLED },
        deps,
      )
      await orm
        .update(patients)
        .set({ phoneE164: PHONE_A, updatedAt: NOW })
        .where(eq(patients.id, PATIENT))
    })
    expect(
      (await allRows(id)).filter((r) => r.deletedAt === null),
    ).toHaveLength(0)

    // Cancel preserves history
    await inClinic(async (orm) => {
      await orm
        .update(appointments)
        .set({ status: "cancelled", updatedAt: NOW })
        .where(eq(appointments.id, id))
      await reconcileAppointment(
        { clinicId: CLINIC, orm },
        { appointmentId: id, now: NOW, settings: ENABLED },
        deps,
      )
    })
    expect(
      (await allRows(id)).filter((r) => r.deletedAt === null),
    ).toHaveLength(0)
  })

  it("expires stale pending OTPs during repair scan without manufacturing historical confirmations", async () => {
    const challengeId = nextId()
    const otpId = nextId()
    await inClinic(async (orm) => {
      await orm.insert(bookingPhoneChallenges).values({
        id: challengeId,
        clinicId: CLINIC,
        phoneE164: PHONE_A,
        secretDigest: Buffer.alloc(32, 1),
        createdAt: "2026-06-01T07:00:00.000Z",
        expiresAt: "2026-06-01T07:05:00.000Z",
      })
      await orm.insert(outboundMessages).values({
        id: otpId,
        clinicId: CLINIC,
        phoneChallengeId: challengeId,
        kind: "phone_otp",
        channel: "sms",
        toE164: PHONE_A,
        status: "pending",
        idempotencyKey: `otp:${challengeId}`,
        scheduledAt: "2026-06-01T07:00:00.000Z",
      })
    })

    const page = await inClinic((orm) =>
      reconcileRepairPage(
        { clinicId: CLINIC, orm },
        { afterId: null, limit: 10, now: NOW, settings: ENABLED },
        deps,
      ),
    )
    expect(page.processed).toBeGreaterThan(0)
    const [otp] = await inClinic((orm) =>
      orm.select().from(outboundMessages).where(eq(outboundMessages.id, otpId)),
    )
    expect(otp?.status).toBe("failed")
    expect(otp?.failureCode).toBe("otp_expired")
  })
})
