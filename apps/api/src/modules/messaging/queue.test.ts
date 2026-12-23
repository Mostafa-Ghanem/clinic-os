import { branches, clinics } from "@clinic-os/db/schema/locations"
import { messageTemplates } from "@clinic-os/db/schema/message-templates"
import { outboundMessages } from "@clinic-os/db/schema/outbound-messages"
import { patients } from "@clinic-os/db/schema/patients"
import { appointments } from "@clinic-os/db/schema/scheduling"
import { services } from "@clinic-os/db/schema/services"
import { memberships, providers, users } from "@clinic-os/db/schema/staff"
import { createTestDatabase, type TestDatabase } from "@clinic-os/db/test"
import type { Id, Instant, Mobile } from "@clinic-os/shared/base"
import { eq } from "drizzle-orm"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { createFakeChannels } from "./channels.ts"
import type { DispatchScope } from "./dispatch-repo.ts"
import { preferencesRepository } from "./preferences-repo.ts"
import {
  createMemoryQueue,
  createMessagingWorker,
  createPgBossPort,
  type MessageJob,
  type WorkerErrorCode,
} from "./queue.ts"

const CLINIC_A = "018f0f0f-0000-7000-8000-0000000aa001" as Id
const CLINIC_B = "018f0f0f-0000-7000-8000-0000000bb001" as Id
const BRANCH = "018f0f0f-0000-7000-8000-0000000aa002" as Id
const USER = "018f0f0f-0000-7000-8000-0000000aa003" as Id
const PROVIDER = "018f0f0f-0000-7000-8000-0000000aa004" as Id
const SERVICE = "018f0f0f-0000-7000-8000-0000000aa005" as Id
const PATIENT = "018f0f0f-0000-7000-8000-0000000aa006" as Id
const PHONE = "+201000000701" as Mobile
const NOW = "2026-08-01T08:00:00.000Z" as Instant

let seq = 500
const nextId = () =>
  `018f0f0f-0000-7000-8000-00000005${String(++seq).padStart(4, "0")}` as Id

let dayOffset = 5
const nextSlot = () => {
  const start = new Date(Date.UTC(2026, 7, ++dayOffset, 10, 0, 0))
  const end = new Date(start.getTime() + 30 * 60_000)
  return {
    startsAt: start.toISOString() as Instant,
    endsAt: end.toISOString() as Instant,
  }
}

describe("messaging queue and recovery worker", () => {
  let db: TestDatabase

  const runInClinic = <T>(
    clinicId: Id,
    fn: (scope: DispatchScope) => Promise<T>,
  ) =>
    db.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", clinicId)
      return fn({ clinicId, orm: tx.orm })
    })

  const seedDueMessage = async (
    scheduledAt: Instant = NOW,
  ): Promise<{ messageId: Id }> => {
    const appointmentId = nextId()
    const messageId = nextId()
    const slot = nextSlot()
    await runInClinic(CLINIC_A, async ({ orm }) => {
      await orm.insert(appointments).values({
        id: appointmentId,
        clinicId: CLINIC_A,
        patientId: PATIENT,
        providerId: PROVIDER,
        serviceId: SERVICE,
        branchId: BRANCH,
        startsAt: slot.startsAt,
        endsAt: slot.endsAt,
        status: "confirmed",
        source: "online",
        bookingCode: `QUEU${appointmentId.slice(-8).toUpperCase()}`,
      })
      await orm.insert(outboundMessages).values({
        id: messageId,
        clinicId: CLINIC_A,
        appointmentId,
        kind: "reminder_24h",
        channel: "chat",
        toE164: PHONE,
        status: "pending",
        idempotencyKey: `${appointmentId}:${slot.startsAt}:reminder_24h`,
        scheduledAt,
      })
    })
    return { messageId }
  }

  beforeAll(async () => {
    db = await createTestDatabase()
    await db.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      await tx.orm
        .insert(users)
        .values({ id: USER, name: "Synthetic", email: "queue@example.test" })
    })
    await runInClinic(CLINIC_A, async ({ orm }) => {
      await orm.insert(clinics).values({
        id: CLINIC_A,
        name: "عيادة الطابور",
        slug: "queue-clinic",
        remindersEnabled: true,
        reminderChannel: "chat",
        smsFallback: true,
      })
      await orm.insert(memberships).values({
        id: nextId(),
        clinicId: CLINIC_A,
        userId: USER,
        role: "owner",
      })
      await orm.insert(branches).values({
        id: BRANCH,
        clinicId: CLINIC_A,
        name: "Main",
      })
      await orm.insert(providers).values({
        id: PROVIDER,
        clinicId: CLINIC_A,
        userId: USER,
        displayName: "Dr. Queue",
        specialtyCode: "general",
      })
      await orm.insert(services).values({
        id: SERVICE,
        clinicId: CLINIC_A,
        nameAr: "كشف",
        kind: "consultation",
        durationMin: 30,
        pricePiastres: 10000,
      })
      await orm.insert(patients).values({
        id: PATIENT,
        clinicId: CLINIC_A,
        fullName: "Synthetic Patient",
        fullNameNormalized: "synthetic patient",
        sex: "unknown",
        phoneE164: PHONE,
      })
      await orm.insert(messageTemplates).values({
        id: nextId(),
        clinicId: CLINIC_A,
        kind: "reminder_24h",
        locale: "ar",
        body: "تذكير {{clinicName}} {{cairoDate}} {{cairoTime}}",
        variables: ["clinicName", "cairoDate", "cairoTime"],
      })
      await preferencesRepository.grantOptIn(
        { clinicId: CLINIC_A, orm },
        { id: nextId(), phoneE164: PHONE, verifiedAt: NOW },
      )
    })
  })

  afterAll(async () => {
    await db?.close()
  })

  it("refuses to open pg-boss on PGlite", () => {
    expect(() =>
      createPgBossPort(
        {
          databaseMode: "pglite",
          connectionString: "postgresql://queue:secret@localhost:5432/clinic",
          schema: "pgboss_queue",
        },
        () => ({
          start: async () => undefined,
          send: async () => undefined,
          work: async () => undefined,
          stop: async () => undefined,
        }),
      ),
    ).toThrow(/PGlite/i)
  })

  it("recovers pending work committed before enqueue, deduplicates jobs, and keeps payloads secret-free", async () => {
    const { messageId } = await seedDueMessage()
    const captured: MessageJob[] = []
    const baseQueue = createMemoryQueue()
    const queue = {
      ...baseQueue,
      async enqueue(job: MessageJob) {
        captured.push(job)
        await baseQueue.enqueue(job)
      },
    }
    const channels = createFakeChannels()
    const worker = createMessagingWorker({
      clinicIds: [CLINIC_A],
      runInClinic,
      queue,
      channels,
      now: () => NOW,
      newId: nextId,
    })

    await worker.start()
    await worker.tick()
    await baseQueue.processAll()
    await worker.stop()

    expect(
      captured.every(
        (j) =>
          Object.keys(j).sort().join(",") === "attempt,clinicId,messageId" &&
          !JSON.stringify(j).includes(PHONE),
      ),
    ).toBe(true)
    expect(channels.chat.accepted).toHaveLength(1)
    const [row] = await runInClinic(CLINIC_A, ({ orm }) =>
      orm
        .select()
        .from(outboundMessages)
        .where(eq(outboundMessages.id, messageId)),
    )
    expect(row?.status).toBe("sent")
  })

  it("suppresses overlapping ticks and wraps fair cursor across bounded pages", async () => {
    await seedDueMessage()
    await seedDueMessage()
    await seedDueMessage()
    const seen: string[] = []
    const queue = createMemoryQueue()
    const worker = createMessagingWorker({
      clinicIds: [CLINIC_A],
      runInClinic,
      queue: {
        ...queue,
        async enqueue(job) {
          seen.push(job.messageId)
          await queue.enqueue(job)
        },
      },
      channels: createFakeChannels(),
      now: () => NOW,
      newId: nextId,
      pageSize: 2,
    })

    const [first, second] = await Promise.all([worker.tick(), worker.tick()])
    expect(first).toBe(true)
    expect(second).toBe(false)
    expect(seen.length).toBeLessThanOrEqual(2)

    await worker.tick()
    expect(seen.length).toBeGreaterThanOrEqual(2)
  })

  it("rejects malformed payloads and wrong-clinic jobs without leaking secrets", async () => {
    const errors: WorkerErrorCode[] = []
    const queue = createMemoryQueue()
    const channels = createFakeChannels()
    const worker = createMessagingWorker({
      clinicIds: [CLINIC_A],
      runInClinic,
      queue,
      channels,
      now: () => NOW,
      newId: nextId,
      onError: (code) => errors.push(code),
    })

    expect(
      await worker.handleJob({
        clinicId: CLINIC_A,
        messageId: nextId(),
        extraSecret: "do-not-leak",
      }),
    ).toBe("rejected")
    expect(
      await worker.handleJob({
        clinicId: CLINIC_B,
        messageId: nextId(),
        attempt: 0,
      }),
    ).toBe("rejected")
    expect(errors).toEqual(["invalid_payload", "wrong_clinic"])
    expect(channels.chat.accepted).toHaveLength(0)
  })

  it("stops retrying after bounded attempts on handler failure", async () => {
    const queue = createMemoryQueue({ maxAttempts: 2 })
    let calls = 0
    await queue.start(async () => {
      calls += 1
      throw new Error("transient_secret_value")
    })
    await queue.enqueue({ clinicId: CLINIC_A, messageId: nextId(), attempt: 0 })
    await queue.processAll()
    await queue.stop()

    expect(calls).toBe(2)
    expect(queue.exhaustedCount).toBe(1)
    expect(queue.pendingCount).toBe(0)
  })
})
