import type { Database } from "@clinic-os/db/db"
import { createTestDatabase, type TestDatabase } from "@clinic-os/db/test"
import { Hono } from "hono"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import {
  AppError,
  type HttpEnv,
  onError,
  type RequestLogEntry,
  requestContext,
} from "../../lib/http.ts"
import { quotaDigest } from "../auth/sign-in-limit.ts"
import {
  BOOKING_MANAGEMENT_LIMIT,
  CHALLENGE_CLIENT_LIMIT,
  consumeSmsCeiling,
  enforcePublicLimit,
  PUBLIC_READ_LIMIT,
  type PublicLimitInput,
  resolveBookingClientAddress,
  SMS_CLINIC_DAY_LIMIT,
  SMS_CLINIC_HOUR_LIMIT,
  SMS_SYSTEM_HOUR_LIMIT,
} from "./limits.ts"

const SECRET = "synthetic-booking-limit-secret"
const BASE_MS = Date.parse("2026-12-23T12:00:00.000Z")

function readInput(client: string, nowMs = BASE_MS): PublicLimitInput {
  return { operation: "read", secret: SECRET, client, nowMs }
}

function challengeInput(
  client: string,
  slug: string,
  phoneIndex: number,
  nowMs = BASE_MS,
): PublicLimitInput {
  return {
    operation: "challenge",
    secret: SECRET,
    client,
    slug,
    phoneE164: `+2010${String(phoneIndex).padStart(8, "0")}`,
    nowMs,
  }
}

function bookingInput(client: string, nowMs = BASE_MS): PublicLimitInput {
  return { operation: "booking-management", secret: SECRET, client, nowMs }
}

describe("public booking quotas", () => {
  let testDb: TestDatabase
  const enforce = (input: PublicLimitInput) =>
    enforcePublicLimit(testDb.database, input)
  const limited = (
    input: PublicLimitInput,
    database: Database = testDb.database,
  ) =>
    expect(enforcePublicLimit(database, input)).rejects.toMatchObject({
      code: "RATE_LIMITED",
    })

  beforeAll(async () => {
    testDb = await createTestDatabase()
  })

  afterAll(async () => {
    await testDb?.close()
  })

  it("shares the clinic ceiling with booking codes and spends nothing when full", async () => {
    // Its own day, so other tests' counters do not reach it.
    const day = BASE_MS + 30 * 24 * 60 * 60_000
    const slug = "ceiling-clinic"
    const text = (nowMs: number) =>
      consumeSmsCeiling(testDb.database, { secret: SECRET, slug, nowMs })
    for (let count = 0; count < SMS_CLINIC_HOUR_LIMIT; count += 1) {
      expect(await text(day)).toBe(true)
    }
    const spent = () =>
      testDb.admin.query(
        "SELECT sum(attempts)::int AS total FROM sign_in_limits",
      )
    const before = (await spent()).rows
    expect(await text(day)).toBe(false)
    await limited(challengeInput("198.51.100.77", slug, 4242, day))
    expect(await text(day)).toBe(false)
    const after = (await spent()).rows
    // Refused requests spend neither the phone rows nor a ceiling row.
    expect(after).toEqual(before)
  })

  it("limits reads per client, persists across a fresh handle, and resets at the boundary", async () => {
    const client = "198.51.100.1"
    for (let attempt = 0; attempt < PUBLIC_READ_LIMIT; attempt += 1)
      await enforce(readInput(client))

    const reopened: Database = {
      close: () => Promise.resolve(),
      transaction: (run) => testDb.database.transaction(run),
    }
    await limited(readInput(client), reopened)
    await enforce(readInput(client, BASE_MS + 60_000))
  })

  it("limits challenges across slugs and applies the per-phone cap and cooldown", async () => {
    const client = "198.51.100.2"
    const attempt = {
      operation: "challenge-client",
      secret: SECRET,
      client,
      nowMs: BASE_MS,
    } as const
    for (let index = 0; index < CHALLENGE_CLIENT_LIMIT; index += 1)
      await enforce(attempt)
    await limited(attempt)

    const pairClient = "198.51.100.3"
    const pair = (
      nowMs = BASE_MS,
      client = pairClient,
      slug = "synthetic-clinic-pair",
    ) => challengeInput(client, slug, 30, nowMs)
    await enforce(pair())
    await limited(pair(BASE_MS + 59_999))
    await enforce(pair(BASE_MS + 60_000))
    await enforce(pair(BASE_MS + 120_000))
    // 4th attempt in 10m window is rejected even from a rotating client IP.
    await limited(pair(BASE_MS + 180_000))
    await limited(pair(BASE_MS + 180_000, "198.51.100.4"))
    // Global per-phone quota is 5/hour across all IPs and slugs.
    await enforce(
      pair(BASE_MS + 180_000, pairClient, "synthetic-clinic-other-1"),
    )
    await enforce(
      pair(BASE_MS + 180_000, pairClient, "synthetic-clinic-other-2"),
    )
    await limited(
      pair(BASE_MS + 180_000, "198.51.100.14", "synthetic-clinic-other-3"),
    )
  })

  it("caps texts per clinic and for the whole system, whoever asks", async () => {
    const start = BASE_MS + 40 * 86_400_000
    let person = 1000
    // Every request comes from a new client for a new phone.
    const text = (slug: string, nowMs = start) => {
      person += 1
      return challengeInput(`client-${person}`, slug, person, nowMs)
    }
    for (let sent = 0; sent < SMS_CLINIC_HOUR_LIMIT; sent += 1)
      await enforce(text("ceiling-0"))
    await limited(text("ceiling-0"))
    // Another clinic is not affected, until the system itself is full.
    let total = SMS_CLINIC_HOUR_LIMIT
    for (let clinic = 1; total < SMS_SYSTEM_HOUR_LIMIT; clinic += 1) {
      for (
        let sent = 0;
        sent < SMS_CLINIC_HOUR_LIMIT && total < SMS_SYSTEM_HOUR_LIMIT;
        sent += 1
      ) {
        await enforce(text(`ceiling-${clinic}`))
        total += 1
      }
    }
    await limited(text("ceiling-unused"))
    await enforce(text("ceiling-0", start + 3_600_000))
  })

  it("caps texts per clinic per day", async () => {
    const start = BASE_MS + 50 * 86_400_000
    for (let sent = 0; sent < SMS_CLINIC_DAY_LIMIT; sent += 1) {
      const hour = Math.floor(sent / SMS_CLINIC_HOUR_LIMIT)
      await enforce(
        challengeInput(
          `day-client-${sent}`,
          "daily-ceiling",
          5000 + sent,
          start + hour * 3_600_000,
        ),
      )
    }
    await limited(
      challengeInput(
        "day-client-last",
        "daily-ceiling",
        9000,
        start + 20 * 3_600_000,
      ),
    )
  })

  it("does not spend the clinic ceiling on refused requests", async () => {
    const start = BASE_MS + 60 * 86_400_000
    const same = challengeInput("repeat-client", "refused-ceiling", 9500, start)
    await enforce(same)
    for (let index = 0; index < SMS_CLINIC_HOUR_LIMIT; index += 1)
      await limited(same)
    await enforce(
      challengeInput("other-client", "refused-ceiling", 9501, start),
    )
  })

  it("keeps the phone and clinic allowance when a later ceiling refuses", async () => {
    const start = BASE_MS + 70 * 86_400_000
    const slug = "refused-clinic"
    const spent = async () =>
      (
        await testDb.admin.query<{ total: number }>(
          "SELECT coalesce(sum(attempts), 0)::int AS total FROM sign_in_limits WHERE window_start >= $1::timestamptz",
          [new Date(start).toISOString()],
        )
      ).rows[0]?.total
    // Other clinics fill the hourly ceiling of the whole system.
    for (let sent = 0; sent < SMS_SYSTEM_HOUR_LIMIT; sent += 1) {
      const other = `other-clinic-${Math.floor(sent / SMS_CLINIC_HOUR_LIMIT)}`
      expect(
        await consumeSmsCeiling(testDb.database, {
          secret: SECRET,
          slug: other,
          nowMs: start,
        }),
      ).toBe(true)
    }
    const before = await spent()
    // More refusals than the phone and the clinic are allowed in an hour.
    for (let index = 0; index < SMS_CLINIC_HOUR_LIMIT + 1; index += 1)
      await limited(
        challengeInput(
          `refused-${index}`,
          slug,
          index % 2 === 0 ? 9600 : 9700 + index,
          start,
        ),
      )
    expect(await spent()).toBe(before)
  })

  it("shares the booking and management quota and keeps staff counters separate", async () => {
    const client = "198.51.100.5"
    for (let attempt = 0; attempt < BOOKING_MANAGEMENT_LIMIT; attempt += 1)
      await enforce(bookingInput(client))
    await limited(bookingInput(client))

    const staffClient = "198.51.100.6"
    const staffDigest = quotaDigest(SECRET, "client", staffClient)
    await testDb.admin.query(
      `INSERT INTO sign_in_limits
       (scope, subject_digest, window_start, attempts, expires_at)
       VALUES ('client', $1, $2::timestamptz, 1, $3::timestamptz)`,
      [
        staffDigest,
        new Date(BASE_MS).toISOString(),
        new Date(BASE_MS + 600_000).toISOString(),
      ],
    )
    await enforce(readInput(staffClient))
    const staffRows = await testDb.admin.query<{ attempts: number }>(
      "SELECT attempts FROM sign_in_limits WHERE scope = 'client' AND subject_digest = $1",
      [staffDigest],
    )
    expect(staffRows.rows).toEqual([{ attempts: 1 }])
  })

  it("uses trusted ingress resolution and collapses mapped IPv4 addresses", () => {
    const resolve = (peer: string, headers: Headers) =>
      resolveBookingClientAddress(peer, headers, new Set(["192.0.2.10"]))
    expect(
      resolve(
        "::ffff:192.0.2.10",
        new Headers({ "x-real-ip": "::ffff:198.51.100.8" }),
      ),
    ).toBe("198.51.100.8")
    expect(
      resolveBookingClientAddress(
        "198.51.100.9",
        new Headers({
          "x-forwarded-for": "203.0.113.10",
          "x-real-ip": "203.0.113.11",
        }),
        undefined,
      ),
    ).toBe("198.51.100.9")
    expect(() => resolve("192.0.2.11", new Headers())).toThrow(AppError)
    expect(() => resolve("192.0.2.10", new Headers())).toThrow(AppError)
  })

  it("returns a generic 429 and logs only request metadata", async () => {
    const client = "198.51.100.7"
    for (let attempt = 0; attempt < PUBLIC_READ_LIMIT; attempt += 1)
      await enforce(readInput(client))

    const logs: RequestLogEntry[] = []
    const app = new Hono<HttpEnv>()
    app.use(
      "*",
      requestContext(
        (entry) => logs.push(entry),
        () => "synthetic-request-id",
        () => 0,
      ),
    )
    app.onError(onError)
    app.get("/limited", async (context) => {
      await enforce(readInput(client))
      return context.json({ ok: true })
    })

    const response = await app.request("/limited")
    const body = await response.text()
    expect(response.status).toBe(429)
    expect(body).toContain("RATE_LIMITED")
    expect(body).not.toContain(client)
    expect(logs).toEqual([
      {
        requestId: "synthetic-request-id",
        method: "GET",
        status: 429,
        elapsedMs: 0,
      },
    ])
  })
})
