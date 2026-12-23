import { branches, clinics } from "@clinic-os/db/schema/locations"
import { schedules } from "@clinic-os/db/schema/scheduling"
import { services } from "@clinic-os/db/schema/services"
import { memberships, providers, users } from "@clinic-os/db/schema/staff"
import { createTestDatabase, type TestDatabase } from "@clinic-os/db/test"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { createApp } from "../../app.ts"
import type { BookingSetup } from "./routes.ts"

const id = (n: number) =>
  `018f2f0f-0000-7000-8000-${String(n).padStart(12, "0")}`
const now = "2026-02-01T00:00:00.000Z"
const slot1 = "2026-02-03T08:00:00.000Z"
const slot2 = "2026-02-03T08:30:00.000Z"
const phone = "+201012345678"
const secret = "synthetic-booking-limit-secret-0123456789"
const otpSecret = Buffer.alloc(32, 5)

let db: TestDatabase
let sequence = 300
let lastCode = ""

beforeAll(async () => {
  db = await createTestDatabase()
  await db.database.transaction(async (tx) => {
    await tx.setRole("clinic_auth")
    await tx.orm.insert(users).values({
      id: id(2),
      name: "Synthetic Route Owner",
      email: "route-owner@example.test",
    })
  })
  await db.database.transaction(async (tx) => {
    await tx.setRole("clinic_app")
    await tx.setLocal("app.clinic_id", id(1))
    await tx.orm.insert(clinics).values({
      id: id(1),
      name: "عيادة مسار",
      slug: "route-test",
      published: true,
    })
    await tx.orm
      .insert(memberships)
      .values({ id: id(3), clinicId: id(1), userId: id(2), role: "owner" })
    await tx.orm
      .insert(branches)
      .values({ id: id(4), clinicId: id(1), name: "فرع مسار" })
    await tx.orm.insert(providers).values({
      id: id(5),
      clinicId: id(1),
      userId: id(2),
      displayName: "طبيب مسار",
    })
    await tx.orm.insert(services).values({
      id: id(6),
      clinicId: id(1),
      nameAr: "كشف مسار",
      kind: "consultation",
      durationMin: 30,
      pricePiastres: 12000,
      onlineVisible: true,
    })
    await tx.orm.insert(schedules).values({
      id: id(7),
      clinicId: id(1),
      providerId: id(5),
      branchId: id(4),
      weekday: 2,
      startTime: "10:00",
      endTime: "11:30",
      slotMin: 30,
    })
  })
})

afterAll(async () => db?.close())

function buildApp(withSms = true) {
  return createApp({
    logger: () => undefined,
    booking: {
      database: db.database,
      secret,
      otpSecret,
      clock: () => new Date(now),
      newId: () => id(sequence++),
      newCode: () => "246810",
      bookingCode: () => "RTE123RTE123",
      ...(withSms
        ? {
            sms: {
              synthetic: true,
              async send({ code }) {
                lastCode = code
                return { providerMessageId: `route-${id(sequence++)}` }
              },
            },
          }
        : {}),
    },
  })
}

const json = (body: unknown) => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
})

describe("public booking routes", () => {
  it("runs catalog, slots, challenge, book, and manage flow with no-store headers", async () => {
    const app = buildApp(true)

    const catalogRes = await app.request("/v1/public/clinics/route-test")
    expect(catalogRes.status).toBe(200)
    expect(catalogRes.headers.get("cache-control")).toBe("no-store")
    const catalog = (await catalogRes.json()) as {
      data: { slug: string; services: Array<{ id: string }> }
    }
    expect(catalog.data.slug).toBe("route-test")
    expect(catalog.data.services).toHaveLength(1)

    const missingRes = await app.request("/v1/public/clinics/does-not-exist")
    expect(missingRes.status).toBe(404)

    const slotsUrl = `/v1/public/clinics/route-test/slots?date=2026-02-03&branchId=${id(4)}&providerId=${id(5)}&serviceId=${id(6)}`
    const slotsRes = await app.request(slotsUrl)
    expect(slotsRes.status).toBe(200)
    expect(slotsRes.headers.get("cache-control")).toBe("no-store")
    const slots = (await slotsRes.json()) as {
      data: { available: Array<{ startsAt: string }> }
    }
    expect(slots.data.available.map((s) => s.startsAt)).toContain(slot1)

    const dupRes = await app.request(`${slotsUrl}&date=2026-02-04`)
    expect(dupRes.status).toBe(400)

    const challengeRes = await app.request(
      "/v1/public/clinics/route-test/challenges",
      json({ phoneE164: phone }),
    )
    expect(challengeRes.status).toBe(200)
    expect(lastCode).toBe("246810")
    const challenge = (await challengeRes.json()) as {
      data: { challengeHandle: string; expiresAt: string }
    }
    expect(challenge.data.challengeHandle).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(challenge.data).not.toHaveProperty("generation")

    const bookRes = await app.request(
      "/v1/public/clinics/route-test/bookings",
      json({
        fullName: "مريض مسار تجريبي",
        phoneE164: phone,
        challengeHandle: challenge.data.challengeHandle,
        code: lastCode,
        branchId: id(4),
        providerId: id(5),
        serviceId: id(6),
        startsAt: slot1,
        reminderOptIn: false,
      }),
    )
    expect(bookRes.status).toBe(201)
    expect(bookRes.headers.get("cache-control")).toBe("no-store")
    const booked = (await bookRes.json()) as {
      data: { bookingCode: string; status: string; manageToken: string }
    }
    expect(booked.data.bookingCode).toBe("RTE123RTE123")
    expect(booked.data.status).toBe("confirmed")

    const reschRes = await app.request(
      "/v1/public/clinics/route-test/manage",
      json({
        token: booked.data.manageToken,
        action: "reschedule",
        startsAt: slot2,
      }),
    )
    expect(reschRes.status).toBe(200)
    const rescheduled = (await reschRes.json()) as {
      data: { startsAt: string; manageToken: string }
    }
    expect(rescheduled.data.startsAt).toBe(slot2)

    const replayRes = await app.request(
      "/v1/public/clinics/route-test/manage",
      json({ token: booked.data.manageToken, action: "acknowledge" }),
    )
    expect(replayRes.status).toBe(400)

    const cancelRes = await app.request(
      "/v1/public/clinics/route-test/manage",
      json({ token: rescheduled.data.manageToken, action: "cancel" }),
    )
    expect(cancelRes.status).toBe(200)
    const cancelled = (await cancelRes.json()) as {
      data: { status: string; manageToken: string | null }
    }
    expect(cancelled.data.status).toBe("cancelled")
    expect(cancelled.data.manageToken).toBeNull()
  })

  it("refuses to start with live texts and no bot check", () => {
    const mount = (extra: Partial<BookingSetup>) =>
      createApp({
        logger: () => undefined,
        booking: { database: db.database, secret, otpSecret, ...extra },
      })
    const live = { send: async () => ({ providerMessageId: "live-1" }) }
    const botCheck = { verify: async () => true }
    expect(() => mount({ sms: live })).toThrow("Live SMS requires a bot check")
    expect(() => mount({ requireBotCheck: true })).toThrow(
      "bot check is required",
    )
    expect(() => mount({ sms: live, botCheck })).not.toThrow()
    expect(() => mount({ sms: { ...live, synthetic: true } })).not.toThrow()
  })

  it("fails closed when sms port is omitted on challenges", async () => {
    const app = buildApp(false)
    const res = await app.request(
      "/v1/public/clinics/route-test/challenges",
      json({ phoneE164: "+201112345678" }),
    )
    expect(res.status).toBe(500)
  })

  it("passes the visitor's token to the bot check and sends nothing when it fails", async () => {
    const seen: unknown[] = []
    let texts = 0
    // A day later, so the client quota spent by the other tests has ended.
    const dayAfter = new Date(Date.parse(now) + 86_400_000)
    const app = createApp({
      logger: () => undefined,
      booking: {
        database: db.database,
        secret,
        otpSecret,
        clock: () => dayAfter,
        newId: () => id(sequence++),
        sms: {
          send: async () => {
            texts += 1
            return { providerMessageId: `bot-check-${texts}` }
          },
        },
        botCheck: {
          verify: async (input) => {
            seen.push(input)
            return input.token === "synthetic-good-token"
          },
        },
      },
    })
    const ask = (body: object) =>
      app.request("/v1/public/clinics/route-test/challenges", json(body))
    const phoneE164 = "+201212345678"
    expect((await ask({ phoneE164 })).status).toBe(403)
    expect((await ask({ phoneE164, botToken: "bad" })).status).toBe(403)
    expect(texts).toBe(0)
    const accepted = await ask({ phoneE164, botToken: "synthetic-good-token" })
    expect(accepted.status).toBe(200)
    expect(texts).toBe(1)
    expect(seen.at(-1)).toMatchObject({
      token: "synthetic-good-token",
      slug: "route-test",
    })

    // The paid check itself is limited per client as well.
    const checks = seen.length
    for (let attempt = 0; attempt < 12; attempt += 1)
      await ask({ phoneE164, botToken: "bad" })
    expect(seen.length - checks).toBeLessThan(10)
  })
})
