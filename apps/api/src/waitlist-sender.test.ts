import { createServer } from "node:net"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { startServer } from "./index.ts"
import { registerAppointmentRoutes } from "./modules/appointments/routes.ts"
import { createFakeChannels } from "./modules/messaging/channels.ts"
import {
  A,
  config,
  createFixture,
  type Fixture,
  FUTURE_DATE,
} from "./modules/patient-links/fixture.ts"
import { registerWaitlistRoutes } from "./modules/waitlist/routes.ts"

let fixture: Fixture

const staff = `/v1/clinics/${A.clinic}`

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer()
    probe.once("error", reject)
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address()
      probe.close(() => {
        if (typeof address === "object" && address !== null) {
          resolve(address.port)
        } else reject(new Error("No free port"))
      })
    })
  })
}

// The server owns its database handle and closes it; the test keeps ours open.
const borrowed = () => ({
  transaction: fixture.db.database.transaction.bind(fixture.db.database),
  close: async () => {},
})

beforeAll(async () => {
  fixture = await createFixture((app, db) => {
    const deps = { database: db.database, config }
    registerWaitlistRoutes(app, deps)
    registerAppointmentRoutes(app, deps)
  })
  const joined = await fixture.request("secretary", `${staff}/waitlist`, {
    patientId: A.patient,
    providerId: A.provider,
    branchId: A.branch,
    serviceId: A.service,
    dateFrom: FUTURE_DATE,
    dateTo: FUTURE_DATE,
  })
  expect(joined.status).toBe(201)
  await fixture.db.admin.query(
    "UPDATE clinics SET deposit_piastres = 5000, reminder_channel = 'sms' WHERE id = $1",
    [A.clinic],
  )
  const cancelled = await fixture.request(
    "secretary",
    `${staff}/appointments/${A.appointment}`,
    { action: "transition", status: "cancelled" },
    "PATCH",
  )
  expect(cancelled.status).toBe(200)
})

afterAll(async () => {
  vi.useRealTimers()
  await fixture?.db.close()
})

async function start(booking: boolean) {
  const port = await freePort()
  const origin = `http://127.0.0.1:${port}`
  const channels = createFakeChannels()
  const server = await startServer({
    database: borrowed(),
    channels,
    env: {
      NODE_ENV: "test",
      PORT: String(port),
      CLINIC_ORIGIN: origin,
      CLINIC_AUTH_SECRET: config.secret,
      ...(booking
        ? {
            CLINIC_BOOKING_ENABLED: "true",
            CLINIC_SYNTHETIC_MODE: "true",
            CLINIC_DEPOSIT_ENABLED: "true",
            CLINIC_BOOKING_SECRET: "synthetic-sender-booking-secret-32-ch",
            CLINIC_BOOKING_OTP_SECRET: "synthetic-sender-otp-secret-32-chars",
            CLINIC_MESSAGING_CLINIC_IDS: A.clinic,
          }
        : {}),
    },
  })
  return { server, channels, origin }
}

describe("waiting list sender in the running server", () => {
  it("stays off without the booking runtime", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] })
    const { server, channels } = await start(false)
    try {
      expect(vi.getTimerCount()).toBe(0)
      await vi.advanceTimersByTimeAsync(180_000)
      expect(channels.chat.accepted).toHaveLength(0)
    } finally {
      await server.stop()
      vi.useRealTimers()
    }
  })

  it("sends at 60 seconds, once, with a link the server accepts", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] })
    const { server, channels, origin } = await start(true)
    try {
      await vi.advanceTimersByTimeAsync(59_000)
      expect(channels.sms.accepted).toHaveLength(0)
      await vi.advanceTimersByTimeAsync(1_000)
      await vi.waitFor(() => expect(channels.sms.accepted).toHaveLength(1), {
        timeout: 10_000,
      })

      const text = channels.sms.accepted[0]?.text ?? ""
      expect(text).toContain(`${origin}/waitlist#`)
      const accepted = await fetch(`${origin}/v1/public/waitlist/respond`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          token: text.split("#")[1],
          action: "accept",
        }),
      })
      expect(accepted.status).toBe(200)
      // The real composition hands online booking's deposit port to offers.
      expect(await accepted.json()).toMatchObject({
        data: { status: "booked", depositStatus: "pending" },
      })
      const deposits = await fixture.db.admin.query(
        "SELECT amount_piastres FROM booking_deposits",
      )
      expect(deposits.rows).toEqual([{ amount_piastres: 5000 }])
      // The text was counted: four ceiling rows beside the link quota.
      const quotas = await fixture.db.admin.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM sign_in_limits",
      )
      expect(quotas.rows[0]?.n).toBeGreaterThanOrEqual(5)

      await vi.advanceTimersByTimeAsync(120_000)
      expect(channels.sms.accepted).toHaveLength(1)
    } finally {
      await server.stop()
    }
    // Shutdown leaves no interval behind.
    expect(vi.getTimerCount()).toBe(0)
    vi.useRealTimers()
  })
})
