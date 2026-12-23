import { createHmac, timingSafeEqual } from "node:crypto"
import { branches, clinics } from "@clinic-os/db/schema/locations"
import { outboundMessages } from "@clinic-os/db/schema/outbound-messages"
import { patients } from "@clinic-os/db/schema/patients"
import { appointments } from "@clinic-os/db/schema/scheduling"
import { services } from "@clinic-os/db/schema/services"
import { memberships, providers, users } from "@clinic-os/db/schema/staff"
import { createTestDatabase, type TestDatabase } from "@clinic-os/db/test"
import type { Id, Instant, Mobile } from "@clinic-os/shared/base"
import { and, eq } from "drizzle-orm"
import { Hono } from "hono"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { type HttpEnv, onError, requestContext } from "../../lib/http.ts"
import { registerMessageCallbackRoutes } from "./callback-routes.ts"
import {
  type DeliveryCallback,
  type DeliveryCallbackVerifier,
  MAX_CALLBACK_BYTES,
} from "./callbacks.ts"
import { preferencesRepository } from "./preferences-repo.ts"

const CLINIC_A = "018f0f0f-0000-7000-8000-0000000ca001" as Id
const CLINIC_B = "018f0f0f-0000-7000-8000-0000000cb001" as Id
const BRANCH_A = "018f0f0f-0000-7000-8000-0000000ca002" as Id
const USER_A = "018f0f0f-0000-7000-8000-0000000ca003" as Id
const PROVIDER_A = "018f0f0f-0000-7000-8000-0000000ca004" as Id
const SERVICE_A = "018f0f0f-0000-7000-8000-0000000ca005" as Id
const PATIENT_A = "018f0f0f-0000-7000-8000-0000000ca006" as Id
const PHONE = "+201000000801" as Mobile
const OTHER_PHONE = "+201000000899" as Mobile
const SECRET = "test-callback-hmac-secret-at-least-32-chars"

let seq = 800
const nextId = () =>
  `018f0f0f-0000-7000-8000-00000008${String(++seq).padStart(4, "0")}` as Id

let dayOffset = 5
const nextSlot = () => {
  const start = new Date(Date.UTC(2026, 8, ++dayOffset, 10, 0, 0))
  const end = new Date(start.getTime() + 30 * 60_000)
  return {
    startsAt: start.toISOString() as Instant,
    endsAt: end.toISOString() as Instant,
  }
}

function createTestVerifier(
  senderMap: ReadonlyMap<string, string>,
): DeliveryCallbackVerifier & { sign(raw: string): string } {
  const sign = (raw: string) =>
    createHmac("sha256", SECRET).update(raw).digest("hex")
  return {
    sign,
    verify(raw, signature) {
      if (!/^[0-9a-f]{64}$/.test(signature)) return undefined
      if (
        !timingSafeEqual(
          Buffer.from(signature, "hex"),
          Buffer.from(sign(raw), "hex"),
        )
      ) {
        return undefined
      }
      const parsed = JSON.parse(raw) as DeliveryCallback & {
        readonly sender?: string
      }
      if (typeof parsed.sender !== "string") return undefined
      const mappedClinic = senderMap.get(parsed.sender)
      if (mappedClinic === undefined) return undefined
      return {
        clinicId: mappedClinic,
        eventId: parsed.eventId,
        providerMessageId: parsed.providerMessageId,
        channel: parsed.channel,
        occurredAt: parsed.occurredAt,
        signedAt: parsed.signedAt,
        status: parsed.status,
        ...(parsed.destination === undefined
          ? {}
          : { destination: parsed.destination }),
      }
    },
  }
}

describe("delivery callbacks", () => {
  let db: TestDatabase
  let app: Hono<HttpEnv>
  const verifier = createTestVerifier(new Map([["sender-a", CLINIC_A]]))

  const inClinic = <T>(
    clinicId: Id,
    fn: (
      orm: Parameters<typeof preferencesRepository.read>[0]["orm"],
    ) => Promise<T>,
  ) =>
    db.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", clinicId)
      return fn(tx.orm)
    })

  const postCallback = (body: object | string, sig?: string) => {
    const raw =
      typeof body === "string"
        ? body
        : JSON.stringify({ signedAt: "2026-09-01T09:10:00.000Z", ...body })
    return app.request("/v1/callbacks/messages", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-callback-signature": sig ?? verifier.sign(raw),
      },
      body: raw,
    })
  }

  const seedSent = async (opts: {
    channel?: "chat" | "sms"
    providerMsgId: string
    kind?: "booking_confirmation" | "reminder_24h"
  }) => {
    const appointmentId = nextId()
    const messageId = nextId()
    const slot = nextSlot()
    const channel = opts.channel ?? "chat"
    const kind = opts.kind ?? "reminder_24h"
    const idempotencyKey = `${appointmentId}:${slot.startsAt}:${kind}`
    await inClinic(CLINIC_A, async (orm) => {
      await orm.insert(appointments).values({
        id: appointmentId,
        clinicId: CLINIC_A,
        patientId: PATIENT_A,
        providerId: PROVIDER_A,
        serviceId: SERVICE_A,
        branchId: BRANCH_A,
        startsAt: slot.startsAt,
        endsAt: slot.endsAt,
        status: "confirmed",
        source: "online",
        bookingCode: `CALL${appointmentId.slice(-8).toUpperCase()}`,
      })
      await orm.insert(outboundMessages).values({
        id: messageId,
        clinicId: CLINIC_A,
        appointmentId,
        kind,
        channel,
        toE164: PHONE,
        status: "sent",
        providerMsgId: opts.providerMsgId,
        idempotencyKey,
        scheduledAt: "2026-09-01T08:00:00.000Z",
        sentAt: "2026-09-01T08:00:01.000Z",
      })
    })
    return { appointmentId, messageId, idempotencyKey }
  }

  const readRow = (id: Id) =>
    inClinic(CLINIC_A, async (orm) => {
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
        .values({ id: USER_A, name: "Synthetic", email: "cb@example.test" })
    })
    await inClinic(CLINIC_A, async (orm) => {
      await orm.insert(clinics).values({
        id: CLINIC_A,
        name: "عيادة الإشعارات",
        slug: "callback-clinic",
        published: false,
        remindersEnabled: true,
        reminderChannel: "chat",
        smsFallback: true,
      })
      await orm.insert(memberships).values({
        id: nextId(),
        clinicId: CLINIC_A,
        userId: USER_A,
        role: "owner",
      })
      await orm.insert(branches).values({
        id: BRANCH_A,
        clinicId: CLINIC_A,
        name: "Main",
      })
      await orm.insert(providers).values({
        id: PROVIDER_A,
        clinicId: CLINIC_A,
        userId: USER_A,
        displayName: "Dr. Callback",
        specialtyCode: "general",
      })
      await orm.insert(services).values({
        id: SERVICE_A,
        clinicId: CLINIC_A,
        nameAr: "كشف",
        kind: "consultation",
        durationMin: 30,
        pricePiastres: 10000,
      })
      await orm.insert(patients).values({
        id: PATIENT_A,
        clinicId: CLINIC_A,
        fullName: "Synthetic Patient",
        fullNameNormalized: "synthetic patient",
        sex: "unknown",
        phoneE164: PHONE,
      })
    })
    app = new Hono<HttpEnv>()
    app.use(
      "*",
      requestContext(
        () => undefined,
        undefined,
        () => performance.now(),
      ),
    )
    app.onError(onError)
    registerMessageCallbackRoutes(app, {
      database: db.database,
      verifier,
      newId: nextId,
      clock: () => new Date("2026-09-01T09:10:00.000Z"),
      maxSkewMs: 30 * 60_000,
    })
  })

  afterAll(async () => {
    await db?.close()
  })

  it("rejects bad signature, unknown sender, and oversized payload generically", async () => {
    const badSig = await postCallback(
      {
        sender: "sender-a",
        eventId: "e-bad",
        providerMessageId: "p-bad",
        occurredAt: "2026-09-01T09:00:00.000Z",
        status: "delivered",
      },
      "0".repeat(64),
    )
    expect(badSig.status).toBe(401)
    expect(await badSig.text()).not.toContain("p-bad")

    const unknownSender = await postCallback({
      sender: "unknown-sender",
      clinicId: CLINIC_B,
      eventId: "e-unk",
      providerMessageId: "p-unk",
      occurredAt: "2026-09-01T09:00:00.000Z",
      status: "delivered",
    })
    expect(unknownSender.status).toBe(401)

    const huge = "x".repeat(MAX_CALLBACK_BYTES + 1)
    const oversized = await postCallback(huge, "0".repeat(64))
    expect(oversized.status).toBe(400)
  })

  it("advances status monotonically, ignores forged clinic and reordered failed after delivered", async () => {
    const msg = await seedSent({ providerMsgId: "p-mono-1" })

    // Forged clinicId in body is ignored in favor of trusted sender mapping
    const delivered = await postCallback({
      sender: "sender-a",
      clinicId: CLINIC_B,
      eventId: "e-1",
      providerMessageId: "p-mono-1",
      channel: "chat",
      occurredAt: "2026-09-01T09:01:00.000Z",
      status: "delivered",
    })
    expect(delivered.status).toBe(200)
    expect(await delivered.json()).toEqual({ ok: true })
    expect((await readRow(msg.messageId))?.status).toBe("delivered")

    // Reordered failure after delivered does NOT downgrade or trigger fallback
    await postCallback({
      sender: "sender-a",
      eventId: "e-2",
      providerMessageId: "p-mono-1",
      channel: "chat",
      occurredAt: "2026-09-01T09:00:30.000Z",
      status: "failed",
    })
    expect((await readRow(msg.messageId))?.status).toBe("delivered")

    // Advances to read and stays idempotent
    await postCallback({
      sender: "sender-a",
      eventId: "e-3",
      providerMessageId: "p-mono-1",
      channel: "chat",
      occurredAt: "2026-09-01T09:02:00.000Z",
      status: "read",
    })
    await postCallback({
      sender: "sender-a",
      eventId: "e-4",
      providerMessageId: "p-mono-1",
      channel: "chat",
      occurredAt: "2026-09-01T09:03:00.000Z",
      status: "delivered",
    })
    expect((await readRow(msg.messageId))?.status).toBe("read")
  })

  it("creates one SMS fallback on definitive chat failure and ignores duplicate failures", async () => {
    const msg = await seedSent({ providerMsgId: "p-fail-1", channel: "chat" })
    const res1 = await postCallback({
      sender: "sender-a",
      eventId: "e-f1",
      providerMessageId: "p-fail-1",
      channel: "chat",
      occurredAt: "2026-09-01T09:10:00.000Z",
      status: "failed",
    })
    expect(res1.status).toBe(200)
    await postCallback({
      sender: "sender-a",
      eventId: "e-f2",
      providerMessageId: "p-fail-1",
      channel: "chat",
      occurredAt: "2026-09-01T09:10:01.000Z",
      status: "failed",
    })
    const rows = await inClinic(CLINIC_A, (orm) =>
      orm
        .select()
        .from(outboundMessages)
        .where(
          and(
            eq(outboundMessages.clinicId, CLINIC_A),
            eq(outboundMessages.appointmentId, msg.appointmentId),
          ),
        ),
    )
    expect(rows.filter((r) => r.channel === "sms")).toHaveLength(1)
    expect((await readRow(msg.messageId))?.status).toBe("failed")
  })

  it("applies STOP even when unpublished, rejects wrong phone, and ignores stale duplicate STOP after newer opt-in", async () => {
    const msg = await seedSent({ providerMsgId: "p-stop-1" })
    await inClinic(CLINIC_A, (orm) =>
      preferencesRepository.grantOptIn(
        { clinicId: CLINIC_A, orm },
        {
          id: nextId(),
          phoneE164: PHONE,
          verifiedAt: "2026-09-01T08:00:00.000Z" as Instant,
        },
      ),
    )

    // Wrong destination phone is ignored
    await postCallback({
      sender: "sender-a",
      eventId: "e-wrong-phone",
      providerMessageId: "p-stop-1",
      channel: "chat",
      destination: OTHER_PHONE,
      occurredAt: "2026-09-01T09:20:00.000Z",
      status: "stop",
    })
    const stillOptedIn = await inClinic(CLINIC_A, (orm) =>
      preferencesRepository.read({ clinicId: CLINIC_A, orm }, PHONE),
    )
    expect(stillOptedIn.optedIn).toBe(true)

    // Matching STOP opts out even while clinic is unpublished, without saving reply text
    await postCallback({
      sender: "sender-a",
      eventId: "e-stop-ok",
      providerMessageId: "p-stop-1",
      channel: "chat",
      destination: PHONE,
      occurredAt: "2026-09-01T09:25:00.000Z",
      status: "stop",
      replyText: "STOP please ignore text",
    })
    const optedOut = await inClinic(CLINIC_A, (orm) =>
      preferencesRepository.read({ clinicId: CLINIC_A, orm }, PHONE),
    )
    expect(optedOut.optedIn).toBe(false)
    expect((await readRow(msg.messageId))?.replyText).toBeNull()

    // Newer verified opt-in re-enables reminders
    await inClinic(CLINIC_A, (orm) =>
      preferencesRepository.grantOptIn(
        { clinicId: CLINIC_A, orm },
        {
          id: nextId(),
          phoneE164: PHONE,
          verifiedAt: "2026-09-01T10:00:00.000Z" as Instant,
        },
      ),
    )

    // Replayed older STOP after newer opt-in does NOT opt the user out again
    await postCallback({
      sender: "sender-a",
      eventId: "e-stop-stale",
      providerMessageId: "p-stop-1",
      channel: "chat",
      destination: PHONE,
      occurredAt: "2026-09-01T09:25:00.000Z",
      status: "stop",
    })
    const reOptedIn = await inClinic(CLINIC_A, (orm) =>
      preferencesRepository.read({ clinicId: CLINIC_A, orm }, PHONE),
    )
    expect(reOptedIn.optedIn).toBe(true)
  })

  it("rejects stale requests outside the freshness window and deduplicates eventId per clinic", async () => {
    const msg = await seedSent({ providerMsgId: "p-fresh-1", channel: "chat" })
    const stale = await postCallback({
      sender: "sender-a",
      eventId: "e-very-old",
      providerMessageId: "p-fresh-1",
      channel: "chat",
      occurredAt: "2026-09-01T08:00:00.000Z",
      signedAt: "2026-09-01T08:00:00.000Z",
      status: "delivered",
    })
    expect(stale.status).toBe(401)
    expect((await readRow(msg.messageId))?.status).toBe("sent")

    const first = await postCallback({
      sender: "sender-a",
      eventId: "e-dedup-1",
      providerMessageId: "p-fresh-1",
      channel: "chat",
      occurredAt: "2026-09-01T09:10:00.000Z",
      status: "delivered",
    })
    expect(first.status).toBe(200)
    expect((await readRow(msg.messageId))?.status).toBe("delivered")

    const dup = await postCallback({
      sender: "sender-a",
      eventId: "e-dedup-1",
      providerMessageId: "p-fresh-1",
      channel: "chat",
      occurredAt: "2026-09-01T09:10:00.000Z",
      status: "read",
    })
    expect(dup.status).toBe(200)
    // Duplicate eventId was ignored, so status stays delivered (not read).
    expect((await readRow(msg.messageId))?.status).toBe("delivered")
  })
})
