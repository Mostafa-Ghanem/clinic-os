import { branches, clinics } from "@clinic-os/db/schema/locations"
import { messageTemplates } from "@clinic-os/db/schema/message-templates"
import { outboundMessages } from "@clinic-os/db/schema/outbound-messages"
import { patients } from "@clinic-os/db/schema/patients"
import { appointments } from "@clinic-os/db/schema/scheduling"
import { services } from "@clinic-os/db/schema/services"
import { memberships, providers, users } from "@clinic-os/db/schema/staff"
import { createTestDatabase, type TestDatabase } from "@clinic-os/db/test"
import type { Id, Instant, Mobile } from "@clinic-os/shared/base"
import { and, eq } from "drizzle-orm"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { createFakeChannels, type SendAdapter } from "./channels.ts"
import { dispatchMessage } from "./dispatch.ts"
import { type DispatchScope, dispatchRepository } from "./dispatch-repo.ts"
import { preferencesRepository } from "./preferences-repo.ts"

const CLINIC = "018f0f0f-0000-7000-8000-00000000f001" as Id
const BRANCH = "018f0f0f-0000-7000-8000-00000000f002" as Id
const USER = "018f0f0f-0000-7000-8000-00000000f003" as Id
const PROVIDER = "018f0f0f-0000-7000-8000-00000000f004" as Id
const SERVICE = "018f0f0f-0000-7000-8000-00000000f005" as Id
const PATIENT = "018f0f0f-0000-7000-8000-00000000f006" as Id
const PHONE = "+201000000201" as Mobile
const START_BASE = "2026-07-01T08:00:00.000Z" as Instant

let seq = 200
const nextId = () =>
  `018f0f0f-0000-7000-8000-00000002${String(++seq).padStart(4, "0")}` as Id

let dayOffset = 5
const nextSlot = () => {
  const start = new Date(Date.UTC(2026, 6, ++dayOffset, 10, 0, 0))
  const end = new Date(start.getTime() + 30 * 60_000)
  return {
    startsAt: start.toISOString() as Instant,
    endsAt: end.toISOString() as Instant,
  }
}

describe("message dispatch", () => {
  let db: TestDatabase
  let clock = START_BASE

  const runInClinic = <T>(
    clinicId: Id,
    fn: (scope: DispatchScope) => Promise<T>,
  ) =>
    db.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", clinicId)
      return fn({ clinicId, orm: tx.orm })
    })

  const seedMessage = async (opts: {
    status?: "confirmed" | "cancelled"
    kind?: "booking_confirmation" | "reminder_24h"
    channel?: "chat" | "sms"
    scheduledAt?: Instant
    keyOverride?: string
  }) => {
    const appointmentId = nextId()
    const messageId = nextId()
    const slot = nextSlot()
    const kind = opts.kind ?? "reminder_24h"
    const channel = opts.channel ?? "chat"
    const idempotencyKey =
      opts.keyOverride ??
      (kind === "booking_confirmation"
        ? `${appointmentId}:booking_confirmation`
        : `${appointmentId}:${slot.startsAt}:${kind}`)
    await runInClinic(CLINIC, async ({ orm }) => {
      await orm.insert(appointments).values({
        id: appointmentId,
        clinicId: CLINIC,
        patientId: PATIENT,
        providerId: PROVIDER,
        serviceId: SERVICE,
        branchId: BRANCH,
        startsAt: slot.startsAt,
        endsAt: slot.endsAt,
        status: opts.status ?? "confirmed",
        source: "online",
        bookingCode: `DISP${appointmentId.slice(-8).toUpperCase()}`,
      })
      await orm.insert(outboundMessages).values({
        id: messageId,
        clinicId: CLINIC,
        appointmentId,
        kind,
        channel,
        toE164: PHONE,
        status: "pending",
        idempotencyKey,
        scheduledAt: opts.scheduledAt ?? clock,
      })
    })
    return { appointmentId, messageId, idempotencyKey }
  }

  const readRow = (id: Id) =>
    runInClinic(CLINIC, async ({ orm }) => {
      const [row] = await orm
        .select()
        .from(outboundMessages)
        .where(eq(outboundMessages.id, id))
      return row
    })

  beforeAll(async () => {
    db = await createTestDatabase()
    await db.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      await tx.orm
        .insert(users)
        .values({ id: USER, name: "Synthetic", email: "dispatch@example.test" })
    })
    await runInClinic(CLINIC, async ({ orm }) => {
      await orm.insert(clinics).values({
        id: CLINIC,
        name: "عيادة تجريبية",
        slug: "dispatch-clinic",
        remindersEnabled: true,
        reminderChannel: "chat",
        smsFallback: true,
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
        phoneE164: PHONE,
      })
      await orm.insert(messageTemplates).values([
        {
          id: nextId(),
          clinicId: CLINIC,
          kind: "booking_confirmation",
          locale: "ar",
          body: "تأكيد {{clinicName}} {{bookingCode}} {{cairoDate}} {{cairoTime}}",
          variables: ["clinicName", "bookingCode", "cairoDate", "cairoTime"],
        },
        {
          id: nextId(),
          clinicId: CLINIC,
          kind: "reminder_24h",
          locale: "ar",
          body: "تذكير {{clinicName}} {{cairoDate}} {{cairoTime}}",
          variables: ["clinicName", "cairoDate", "cairoTime"],
        },
      ])
      await preferencesRepository.grantOptIn(
        { clinicId: CLINIC, orm },
        { id: nextId(), phoneE164: PHONE, verifiedAt: START_BASE },
      )
    })
  })

  afterAll(async () => {
    await db?.close()
  })

  it("skips early jobs, retires stale schedules and cancelled appointments", async () => {
    clock = START_BASE
    const channels = createFakeChannels()
    const deps = {
      runInClinic,
      channels,
      now: () => clock,
      newId: nextId,
    }

    const early = await seedMessage({
      scheduledAt: "2026-07-01T09:00:00.000Z" as Instant,
    })
    expect(await dispatchMessage(CLINIC, early.messageId, deps)).toBe("skipped")

    const stale = await seedMessage({ keyOverride: "stale:key" })
    expect(await dispatchMessage(CLINIC, stale.messageId, deps)).toBe("retired")
    expect((await readRow(stale.messageId))?.deletedAt).not.toBeNull()

    const cancelled = await seedMessage({ status: "cancelled" })
    expect(await dispatchMessage(CLINIC, cancelled.messageId, deps)).toBe(
      "retired",
    )
    expect(channels.chat.accepted).toHaveLength(0)
  })

  it("retries timeout after acceptance with the same key and prevents duplicate claim", async () => {
    clock = START_BASE
    const channels = createFakeChannels()
    channels.chat.failNext("timeout_after_acceptance")
    const deps = {
      runInClinic,
      channels,
      now: () => clock,
      newId: nextId,
    }
    const { messageId } = await seedMessage({})
    expect(await dispatchMessage(CLINIC, messageId, deps)).toBe(
      "retry_scheduled",
    )
    const afterFirst = await readRow(messageId)
    expect(afterFirst?.failureCode).toBe("retry_1_timeout")
    expect(new Date(afterFirst?.scheduledAt ?? "").toISOString()).toBe(
      "2026-07-01T08:01:00.000Z",
    )

    // Duplicate claim before retry time is skipped
    expect(await dispatchMessage(CLINIC, messageId, deps)).toBe("skipped")

    clock = "2026-07-01T08:01:00.000Z" as Instant
    expect(await dispatchMessage(CLINIC, messageId, deps)).toBe("sent")
    expect(channels.chat.accepted).toHaveLength(1)
  })

  it("caps retries and marks ambiguous timeout with no SMS fallback", async () => {
    clock = START_BASE
    const alwaysTimeout: SendAdapter = {
      async send() {
        return { kind: "retryable", code: "timeout" }
      },
    }
    const channels = createFakeChannels()
    const deps = {
      runInClinic,
      channels: { chat: alwaysTimeout, sms: channels.sms },
      now: () => clock,
      newId: nextId,
    }
    const { appointmentId, messageId } = await seedMessage({})
    expect(await dispatchMessage(CLINIC, messageId, deps)).toBe(
      "retry_scheduled",
    )
    clock = "2026-07-01T08:01:00.000Z" as Instant
    expect(await dispatchMessage(CLINIC, messageId, deps)).toBe(
      "retry_scheduled",
    )
    clock = "2026-07-01T08:06:00.000Z" as Instant
    expect(await dispatchMessage(CLINIC, messageId, deps)).toBe("failed")
    const final = await readRow(messageId)
    expect(final?.status).toBe("failed")
    expect(final?.failureCode).toBe("ambiguous_timeout")
    const allForAppt = await runInClinic(CLINIC, ({ orm }) =>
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
    expect(allForAppt).toHaveLength(1)
  })

  it("creates one SMS fallback on definitive chat failure and never falls back from SMS", async () => {
    clock = START_BASE
    const channels = createFakeChannels()
    channels.chat.failNext("rejected")
    const deps = {
      runInClinic,
      channels,
      now: () => clock,
      newId: nextId,
    }
    const { appointmentId, messageId, idempotencyKey } = await seedMessage({})
    expect(await dispatchMessage(CLINIC, messageId, deps)).toBe(
      "failed_with_sms_fallback",
    )
    const rows = await runInClinic(CLINIC, ({ orm }) =>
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
    const sms = rows.find((r) => r.channel === "sms")
    if (!sms) throw new Error("Expected SMS fallback row")
    expect(sms.status).toBe("pending")
    expect(sms.idempotencyKey).toBe(idempotencyKey)

    channels.sms.failNext("rejected")
    expect(await dispatchMessage(CLINIC, sms.id, deps)).toBe("failed")
    const afterSms = await runInClinic(CLINIC, ({ orm }) =>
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
    expect(afterSms).toHaveLength(2)
  })

  it("preserves monotone delivered status if a callback wins and retires reminders after STOP", async () => {
    clock = START_BASE
    const channels = createFakeChannels()
    const deps = {
      runInClinic,
      channels,
      now: () => clock,
      newId: nextId,
    }
    const msg = await seedMessage({})
    await runInClinic(CLINIC, ({ orm }) =>
      orm
        .update(outboundMessages)
        .set({ status: "delivered", updatedAt: clock })
        .where(eq(outboundMessages.id, msg.messageId)),
    )
    const updated = await runInClinic(CLINIC, (scope) =>
      dispatchRepository.markSent(scope, msg.messageId, "late-1", clock),
    )
    expect(updated).toBe(false)
    expect((await readRow(msg.messageId))?.status).toBe("delivered")

    const reminder = await seedMessage({ kind: "reminder_24h" })
    await runInClinic(CLINIC, ({ orm }) =>
      preferencesRepository.optOut(
        { clinicId: CLINIC, orm },
        nextId(),
        PHONE,
        "2026-07-01T08:00:01.000Z" as Instant,
      ),
    )
    clock = "2026-07-01T08:00:01.000Z" as Instant
    expect(await dispatchMessage(CLINIC, reminder.messageId, deps)).toBe(
      "skipped",
    )
    expect((await readRow(reminder.messageId))?.deletedAt).not.toBeNull()
  })
})
