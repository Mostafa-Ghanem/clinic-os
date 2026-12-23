import { createTestDatabase, type TestDatabase } from "@clinic-os/db/test"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { createApp } from "../../app.ts"
import type { AuthConfig } from "./instance.ts"
import { registerOwner } from "./owner.ts"
import type { AuthSetup } from "./routes.ts"
import {
  canonicalAddress,
  QUOTA_WINDOW_MS,
  quotaDigest,
  readTrustedRelays,
} from "./sign-in-limit.ts"

const ORIGIN = "https://clinic.example.test"
const PASSWORD = "Synthetic-test-123"
const WRONG = "Synthetic-wrong-123"
const AUTH_CONFIG: AuthConfig = {
  trustedOrigin: ORIGIN,
  secret: "synthetic-auth-secret-with-32-characters",
}
const RELAY = "192.0.2.10"

function synthEmail(local: string): string {
  return `${local}${String.fromCharCode(64)}example.test`
}

type Peer = { readonly address: string }

async function signIn(
  app: ReturnType<typeof createApp>,
  email: string,
  peer: Peer,
  options: { readonly realIp?: string[]; readonly password?: string } = {},
): Promise<number> {
  const headers = new Headers({
    origin: ORIGIN,
    "content-type": "application/json",
  })
  for (const value of options.realIp ?? []) headers.append("x-real-ip", value)
  const response = await app.request(
    "/v1/auth/sign-in",
    {
      method: "POST",
      headers,
      body: JSON.stringify({
        email,
        password: options.password ?? WRONG,
      }),
    },
    { incoming: { socket: { remoteAddress: peer.address } } },
  )
  return response.status
}

describe("persistent sign-in quotas", () => {
  let testDb: TestDatabase
  let now: number
  let clock: () => number
  const setup = (overrides: Partial<AuthSetup> = {}): AuthSetup => ({
    database: testDb.database,
    config: AUTH_CONFIG,
    clock,
    ...overrides,
  })
  const existingEmail = synthEmail("limit-existing")

  beforeAll(async () => {
    testDb = await createTestDatabase()
    now = Date.parse("2026-12-23T09:00:00.000Z")
    clock = () => now
    await registerOwner(testDb.database, AUTH_CONFIG, {
      name: "Synthetic Limit Owner",
      email: existingEmail,
      password: PASSWORD,
      clinicName: "Synthetic Limit Clinic",
      clinicSlug: "limit-demo",
    })
  })

  afterAll(async () => {
    await testDb?.close()
  })

  it("allows five pair attempts, refuses the sixth, and allows the next window", async () => {
    const app = createApp({ logger: () => {}, auth: setup() })
    const email = synthEmail("pair-window")
    const peer = { address: "192.0.2.50" }
    const statuses: number[] = []
    for (let attempt = 0; attempt < 6; attempt += 1) {
      statuses.push(await signIn(app, email, peer))
    }
    expect(statuses).toEqual([401, 401, 401, 401, 401, 429])

    now += QUOTA_WINDOW_MS + 1
    expect(await signIn(app, email, peer)).toBe(401)
  })

  it("allows thirty client attempts across identities and refuses the thirty-first", async () => {
    const app = createApp({ logger: () => {}, auth: setup() })
    const peer = { address: "192.0.2.60" }
    const before = await testDb.admin.query<{ count: string }>(
      "SELECT COUNT(*)::text AS count FROM sign_in_limits WHERE scope = 'pair'",
    )
    const statuses: number[] = []
    for (let index = 0; index < 31; index += 1) {
      statuses.push(await signIn(app, synthEmail(`client-${index}`), peer))
    }
    expect(statuses.slice(0, 30).every((status) => status === 401)).toBe(true)
    expect(statuses[30]).toBe(429)
    expect(await signIn(app, synthEmail("client-after-cap"), peer)).toBe(429)
    const after = await testDb.admin.query<{ count: string }>(
      "SELECT COUNT(*)::text AS count FROM sign_in_limits WHERE scope = 'pair'",
    )
    expect(Number(after.rows[0]?.count) - Number(before.rows[0]?.count)).toBe(
      30,
    )
  })

  it("does not let a remote pair exhaust the account for a second trusted client", async () => {
    const app = createApp({
      logger: () => {},
      auth: setup({ trustedRelays: new Set([RELAY]) }),
    })
    const relay = { address: RELAY }
    const statuses: number[] = []
    for (let attempt = 0; attempt < 6; attempt += 1) {
      statuses.push(
        await signIn(app, existingEmail, relay, {
          realIp: ["198.51.100.1"],
        }),
      )
    }
    expect(statuses[5]).toBe(429)
    expect(
      await signIn(app, existingEmail, relay, {
        realIp: ["198.51.100.2"],
        password: PASSWORD,
      }),
    ).toBe(200)
  })

  it("keeps the quota when the app is recreated over the same database", async () => {
    const email = synthEmail("recreated")
    const peer = { address: "192.0.2.80" }
    const first = createApp({ logger: () => {}, auth: setup() })
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await signIn(first, email, peer)
    }
    const second = createApp({ logger: () => {}, auth: setup() })
    expect(await signIn(second, email, peer)).toBe(429)
  })

  it("applies the same quota to unknown and existing accounts", async () => {
    const app = createApp({ logger: () => {}, auth: setup() })
    const peer = { address: "192.0.2.90" }
    const unknown: number[] = []
    const existing: number[] = []
    for (let attempt = 0; attempt < 6; attempt += 1) {
      unknown.push(await signIn(app, synthEmail("never-seen"), peer))
      existing.push(await signIn(app, existingEmail, peer))
    }
    expect(unknown).toEqual([401, 401, 401, 401, 401, 429])
    expect(existing).toEqual([401, 401, 401, 401, 401, 429])
  })

  it("ignores forwarding headers when no relay list is configured", async () => {
    const app = createApp({ logger: () => {}, auth: setup() })
    const email = synthEmail("spoof")
    const peer = { address: "192.0.2.70" }
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await signIn(app, email, peer, { realIp: [`203.0.113.${attempt + 1}`] })
    }
    expect(await signIn(app, email, peer, { realIp: ["203.0.113.99"] })).toBe(
      429,
    )
  })

  it("requires a listed relay and exactly one valid X-Real-IP header", async () => {
    const app = createApp({
      logger: () => {},
      auth: setup({ trustedRelays: new Set([RELAY]) }),
    })
    const email = synthEmail("relay-rules")
    expect(
      await signIn(
        app,
        email,
        { address: "192.0.2.99" },
        {
          realIp: ["198.51.100.5"],
        },
      ),
    ).toBe(403)
    expect(await signIn(app, email, { address: RELAY })).toBe(403)
    expect(
      await signIn(
        app,
        email,
        { address: RELAY },
        {
          realIp: ["198.51.100.5", "198.51.100.6"],
        },
      ),
    ).toBe(403)
    expect(
      await signIn(app, email, { address: RELAY }, { realIp: ["not-an-ip"] }),
    ).toBe(403)
    expect(
      await signIn(
        app,
        email,
        { address: RELAY },
        {
          realIp: ["::ffff:198.51.100.7"],
        },
      ),
    ).toBe(401)
  })

  it("collapses IPv4-mapped IPv6 to its IPv4 form", () => {
    expect(canonicalAddress("::ffff:192.0.2.1")).toBe("192.0.2.1")
    expect(canonicalAddress("::FFFF:c000:201")).toBe("192.0.2.1")
    expect(canonicalAddress("2001:DB8::1")).toBe("2001:db8::1")
    expect(canonicalAddress("example.test")).toBeUndefined()
  })

  it("fails closed at startup without echoing configured values", () => {
    expect(() => readTrustedRelays({ NODE_ENV: "production" })).toThrow(
      "CLINIC_TRUSTED_RELAYS is required in production",
    )
    expect(readTrustedRelays({ NODE_ENV: "development" })).toBeUndefined()
    const secretish = "not-an-ip-SYNTHETIC-VALUE"
    try {
      readTrustedRelays({ CLINIC_TRUSTED_RELAYS: `192.0.2.10,${secretish}` })
      throw new Error("expected a startup failure")
    } catch (error) {
      expect(String(error)).not.toContain(secretish)
    }
    const relays = readTrustedRelays({
      CLINIC_TRUSTED_RELAYS: "192.0.2.10, ::ffff:192.0.2.11",
    })
    expect([...(relays ?? [])].sort()).toEqual(["192.0.2.10", "192.0.2.11"])
  })

  it("keeps identifiers out of request logs and stores only digests", async () => {
    const records: unknown[] = []
    const app = createApp({
      logger: (record) => records.push(record),
      auth: setup(),
    })
    const email = synthEmail("log-check")
    await signIn(app, email, { address: "192.0.2.123" })
    const serialized = JSON.stringify(records)
    expect(serialized).not.toContain(email)
    expect(serialized).not.toContain("192.0.2.123")

    const rows = await testDb.admin.query<{ digest: string }>(
      "SELECT encode(subject_digest, 'hex') AS digest FROM sign_in_limits",
    )
    expect(rows.rows.length).toBeGreaterThan(0)
    for (const row of rows.rows) {
      expect(row.digest).toMatch(/^[0-9a-f]{64}$/)
      expect(row.digest).not.toContain(Buffer.from(email).toString("hex"))
    }
  })

  it("counts a successful sign-in toward the five attempts", async () => {
    const email = synthEmail("success-counts")
    await registerOwner(testDb.database, AUTH_CONFIG, {
      name: "Synthetic Success Owner",
      email,
      password: PASSWORD,
      clinicName: "Synthetic Success Clinic",
      clinicSlug: "success-demo",
    })
    const app = createApp({ logger: () => {}, auth: setup() })
    const peer = { address: "192.0.2.150" }
    const statuses: number[] = []
    statuses.push(await signIn(app, email, peer, { password: PASSWORD }))
    for (let attempt = 0; attempt < 5; attempt += 1) {
      statuses.push(await signIn(app, email, peer))
    }
    expect(statuses).toEqual([200, 401, 401, 401, 401, 429])
  })

  it("keeps a victim's quota when an attacker fills the store from many clients", async () => {
    const app = createApp({ logger: () => {}, auth: setup() })
    const victim = synthEmail("eviction-victim")
    const victimPeer = { address: "192.0.2.200" }
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await signIn(app, victim, victimPeer)
    }
    expect(await signIn(app, victim, victimPeer)).toBe(429)

    // Seed 1200 attacker rows directly (1150 live + 50 expired) using the limiter's digest.
    const liveStart = new Date(now).toISOString()
    const liveExpires = new Date(now + QUOTA_WINDOW_MS).toISOString()
    const expiredStart = new Date(now - QUOTA_WINDOW_MS - 1000).toISOString()
    const expiredAt = new Date(now - 1000).toISOString()

    const digests: Buffer[] = []
    const starts: string[] = []
    const expiries: string[] = []
    for (let client = 0; client < 1200; client += 1) {
      const address = `10.20.${Math.floor(client / 250)}.${(client % 250) + 1}`
      digests.push(quotaDigest(AUTH_CONFIG.secret, "client", address))
      const isExpired = client < 50
      starts.push(isExpired ? expiredStart : liveStart)
      expiries.push(isExpired ? expiredAt : liveExpires)
    }
    await testDb.admin.query(
      `INSERT INTO sign_in_limits (scope, subject_digest, window_start, attempts, expires_at)
       SELECT 'client', d, s, 30, e
       FROM unnest($1::bytea[], $2::timestamptz[], $3::timestamptz[]) AS t(d, s, e)`,
      [digests, starts, expiries],
    )

    // Send a small number of real attacker sign-ins from several addresses.
    for (let idx = 0; idx < 3; idx += 1) {
      const attacker = { address: `10.21.0.${idx + 1}` }
      await signIn(app, synthEmail(`flood-${idx}-0`), attacker)
      await signIn(app, synthEmail(`flood-${idx}-1`), attacker)
    }

    // Victim is still refused with 429; a different person is not rate-limited; expired rows are pruned.
    expect(await signIn(app, victim, victimPeer)).toBe(429)
    expect(
      await signIn(app, synthEmail("other-person"), { address: "192.0.2.201" }),
    ).toBe(401)
    const expiredCount = await testDb.admin.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM sign_in_limits WHERE expires_at <= $1::timestamptz",
      [liveStart],
    )
    expect(expiredCount.rows[0]?.count).toBe("0")
  })
})
