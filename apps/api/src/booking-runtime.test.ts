import { branches, clinics } from "@clinic-os/db/schema/locations"
import { services } from "@clinic-os/db/schema/services"
import { createTestDatabase, type TestDatabase } from "@clinic-os/db/test"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { createApp } from "./app.ts"
import { createBookingRuntimeAdapters } from "./lanes/booking.ts"
import {
  createFakeCallbackVerifier,
  createFakeChannels,
} from "./modules/messaging/channels.ts"
import {
  createMemoryQueue,
  createMessagingWorker,
} from "./modules/messaging/queue.ts"
import { readRuntimeConfig } from "./runtime-config.ts"

const authSecret = "synthetic-runtime-auth-secret-32-chars!!"
const bookingSecret = "synthetic-booking-limit-secret-32-chars!"
const otpSecret = "synthetic-booking-otp-secret-32-chars!!!"
const callbackSecret = "synthetic-callback-hmac-secret-32-chars!"
const postgresUrl = "postgresql://clinic_runtime@127.0.0.1:5432/clinic_os"
const queueUrl = "postgresql://clinic_queue@127.0.0.1:5432/clinic_queue"
const id = (n: number) =>
  `018f2f0f-0000-7000-8000-${String(n).padStart(12, "0")}`
const clinicA = id(1)
const clinicB = id(2)

describe("booking runtime config", () => {
  it("leaves booking disabled when absent so M1 boot stays intact", () => {
    const config = readRuntimeConfig({ CLINIC_AUTH_SECRET: authSecret })
    expect(config.booking).toBeUndefined()
  })

  it.each([
    ["CLINIC_BOOKING_SECRET", "short"],
    ["CLINIC_BOOKING_OTP_SECRET", "short"],
    ["CLINIC_CALLBACK_SECRET", "short"],
  ])("rejects an invalid %s", (key, value) => {
    expect(() =>
      readRuntimeConfig({
        CLINIC_AUTH_SECRET: authSecret,
        CLINIC_BOOKING_ENABLED: "true",
        CLINIC_BOOKING_SECRET: bookingSecret,
        CLINIC_BOOKING_OTP_SECRET: otpSecret,
        CLINIC_SYNTHETIC_MODE: "true",
        [key]: value,
      }),
    ).toThrow(key)
  })

  it("refuses reusing the main database DSN for the queue", () => {
    expect(() =>
      readRuntimeConfig({
        CLINIC_AUTH_SECRET: authSecret,
        CLINIC_DB_MODE: "postgres",
        CLINIC_DATABASE_URL: postgresUrl,
        CLINIC_BOOKING_ENABLED: "true",
        CLINIC_BOOKING_SECRET: bookingSecret,
        CLINIC_BOOKING_OTP_SECRET: otpSecret,
        CLINIC_SYNTHETIC_MODE: "true",
        CLINIC_QUEUE_DATABASE_URL: postgresUrl,
      }),
    ).toThrow("CLINIC_QUEUE_DATABASE_URL must not reuse CLINIC_DATABASE_URL")
  })

  it("refuses synthetic mode and unbacked booking in production", () => {
    expect(() =>
      readRuntimeConfig({
        NODE_ENV: "production",
        CLINIC_AUTH_SECRET: authSecret,
        CLINIC_ORIGIN: "https://clinic.example.test",
        CLINIC_DATABASE_URL: postgresUrl,
        CLINIC_SYNTHETIC_MODE: "true",
      }),
    ).toThrow("Production refuses CLINIC_SYNTHETIC_MODE")

    expect(() =>
      readRuntimeConfig({
        NODE_ENV: "production",
        CLINIC_AUTH_SECRET: authSecret,
        CLINIC_ORIGIN: "https://clinic.example.test",
        CLINIC_DATABASE_URL: postgresUrl,
        CLINIC_BOOKING_ENABLED: "true",
      }),
    ).toThrow(
      "Production booking requires live messaging and payment providers",
    )
  })

  it("accepts opt-in synthetic config with a separate queue DSN", () => {
    const config = readRuntimeConfig({
      CLINIC_AUTH_SECRET: authSecret,
      CLINIC_DB_MODE: "postgres",
      CLINIC_DATABASE_URL: postgresUrl,
      CLINIC_BOOKING_ENABLED: "true",
      CLINIC_SYNTHETIC_MODE: "true",
      CLINIC_DEPOSIT_ENABLED: "true",
      CLINIC_BOOKING_SECRET: bookingSecret,
      CLINIC_BOOKING_OTP_SECRET: otpSecret,
      CLINIC_CALLBACK_SECRET: callbackSecret,
      CLINIC_MESSAGING_CLINIC_IDS: `${clinicA},${clinicB}`,
      CLINIC_QUEUE_DATABASE_URL: queueUrl,
      CLINIC_QUEUE_SCHEMA: "booking_queue",
    })
    expect(config.booking).toEqual({
      enabled: true,
      secret: bookingSecret,
      otpSecret,
      syntheticMode: true,
      depositEnabled: true,
      callbackSecret,
      clinicIds: [clinicA, clinicB],
      queue: { connectionString: queueUrl, schema: "booking_queue" },
    })
  })
})

describe("booking runtime wiring", () => {
  let db: TestDatabase

  beforeAll(async () => {
    db = await createTestDatabase()
    await db.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", clinicA)
      await tx.orm.insert(clinics).values({
        id: clinicA,
        name: "عيادة تشغيل",
        slug: "runtime-clinic",
        published: true,
      })
      await tx.orm
        .insert(branches)
        .values({ id: id(10), clinicId: clinicA, name: "فرع التشغيل" })
      await tx.orm.insert(services).values({
        id: id(11),
        clinicId: clinicA,
        nameAr: "كشف عام",
        kind: "consultation",
        durationMin: 30,
        pricePiastres: 10000,
        onlineVisible: true,
      })
    })
  })

  afterAll(async () => {
    await db?.close()
  })

  it("exposes fake deposit and settlement adapters only in synthetic mode", () => {
    const live = createBookingRuntimeAdapters({ syntheticMode: false })
    expect(live.settlement).toBeUndefined()
    expect(live.bookingPorts.reserveDeposit).toBeUndefined()
    expect(live.managePorts.depositStatus).toBeUndefined()

    const synthetic = createBookingRuntimeAdapters({ syntheticMode: true })
    expect(synthetic.settlement).toBeDefined()
    expect(synthetic.bookingPorts.reserveDeposit).toBeDefined()
    expect(synthetic.managePorts.depositStatus).toBeDefined()
    expect(synthetic.managePorts.cancelPendingDeposit).toBeDefined()
  })

  it("serves public GET, guards booking settings, isolates callbacks, and closes worker cleanly", async () => {
    const adapters = createBookingRuntimeAdapters({ syntheticMode: true })
    const verifier = createFakeCallbackVerifier(
      callbackSecret,
      new Map([[clinicA, clinicA]]),
    )
    const queue = createMemoryQueue()
    const worker = createMessagingWorker({
      clinicIds: [clinicA],
      runInClinic: (clinicId, fn) =>
        db.database.transaction(async (tx) => {
          await tx.setRole("clinic_app")
          await tx.setLocal("app.clinic_id", clinicId)
          return fn({ clinicId, orm: tx.orm })
        }),
      queue,
      channels: createFakeChannels(),
      now: () => "2026-02-01T00:00:00.000Z",
      newId: () => id(99),
    })

    await worker.start()
    try {
      const app = createApp({
        logger: () => undefined,
        auth: {
          database: db.database,
          config: {
            trustedOrigin: "http://127.0.0.1:5173",
            secret: authSecret,
          },
        },
        booking: {
          database: db.database,
          secret: bookingSecret,
          otpSecret: Buffer.from(otpSecret, "utf8"),
          bookingPorts: adapters.bookingPorts,
          managePorts: adapters.managePorts,
        },
        messagingCallbacks: {
          database: db.database,
          verifier,
        },
      })

      const publicRes = await app.request("/v1/public/clinics/runtime-clinic")
      expect(publicRes.status).toBe(200)

      const staffRes = await app.request(
        `/v1/clinics/${clinicA}/booking-settings`,
      )
      expect(staffRes.status).toBe(401)

      const badCb = await app.request("/v1/callbacks/messages", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-callback-signature": "0".repeat(64),
        },
        body: JSON.stringify({
          sender: clinicA,
          eventId: "evt-1",
          providerMessageId: "msg-1",
          channel: "chat",
          occurredAt: "2026-02-01T00:00:00.000Z",
          status: "delivered",
        }),
      })
      expect(badCb.status).toBe(401)
    } finally {
      await worker.stop()
    }
  })
})
