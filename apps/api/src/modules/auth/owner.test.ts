import { createTestDatabase, type TestDatabase } from "@clinic-os/db/test"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { createApp } from "../../app.ts"
import { type AuthSetup, createLimiter } from "./routes.ts"

const origin = "https://clinic.example.test"
const token = "synthetic-local-bootstrap-token"
const password = "Synthetic-test-123"
const email = ["owner-a", String.fromCharCode(64), "example.test"].join("")
const registration = {
  name: " Synthetic Owner A ",
  email: " Owner-A@Example.Test ",
  password,
  clinicName:
    "\u0639\u064a\u0627\u062f\u0629 \u062a\u062c\u0631\u064a\u0628\u064a\u0629",
  clinicSlug: "demo-a",
}

let testDb: TestDatabase | undefined
let app: ReturnType<typeof createApp>
type TestApp = ReturnType<typeof createApp>

function db(): TestDatabase {
  if (testDb === undefined) throw new Error("Test database is unavailable")
  return testDb
}

function setup(overrides: Partial<AuthSetup> = {}): AuthSetup {
  return {
    database: db().database,
    config: {
      trustedOrigin: origin,
      secret: "synthetic-auth-secret-with-32-characters",
      bootstrapToken: token,
    },
    clock: () => 1_000,
    ...overrides,
  }
}

type RequestOptions = {
  bootstrap?: string | null
  requestOrigin?: string
  cookie?: string
}

function requestHeaders(options: RequestOptions = {}) {
  const bootstrap = options.bootstrap === undefined ? token : options.bootstrap
  return new Headers({
    origin: options.requestOrigin ?? origin,
    "content-type": "application/json",
    ...(bootstrap === null ? {} : { "x-clinic-bootstrap": bootstrap }),
    ...(options.cookie === undefined ? {} : { cookie: options.cookie }),
  })
}

function request(
  target: TestApp,
  path: string,
  body: unknown,
  options?: RequestOptions,
) {
  return target.request(path, {
    method: "POST",
    headers: requestHeaders(options),
    ...(body === undefined
      ? {}
      : { body: typeof body === "string" ? body : JSON.stringify(body) }),
  })
}

beforeAll(async () => {
  testDb = await createTestDatabase()
  app = createApp({ logger: () => {}, auth: setup() })
})
afterAll(async () => testDb?.close())

describe("owner onboarding and auth routes", () => {
  it("registers atomically, manages sessions, and rejects unauthorized mutations", async () => {
    expect((await app.request("/v1/auth/session")).status).toBe(401)
    const disabled = createApp({
      logger: () => {},
      auth: setup({
        config: {
          trustedOrigin: origin,
          secret: "synthetic-auth-secret-with-32-characters",
        },
      }),
    })
    const missingToken = await request(
      disabled,
      "/v1/auth/register-owner",
      "not-json",
      { bootstrap: null },
    )
    const wrongOrigin = await request(
      app,
      "/v1/auth/register-owner",
      "not-json",
      { requestOrigin: "https://other.example.test" },
    )
    const wrongToken = await request(
      app,
      "/v1/auth/register-owner",
      registration,
      { bootstrap: "invalid-token" },
    )
    expect([
      missingToken.status,
      wrongOrigin.status,
      wrongToken.status,
    ]).toEqual([403, 403, 403])
    expect(
      (
        await request(
          app,
          "/v1/auth/sign-in",
          { email, password },
          { bootstrap: null, requestOrigin: "https://other.example.test" },
        )
      ).status,
    ).toBe(403)
    expect(
      (
        await app.request("/v1/auth/sign-up/email", {
          method: "POST",
          headers: { origin },
        })
      ).status,
    ).toBe(404)

    const created = await request(app, "/v1/auth/register-owner", registration)
    const { clinicId, userId } = (await created.json()).data as {
      clinicId: string
      userId: string
    }
    expect(created.status).toBe(201)
    expect(created.headers.get("set-cookie")).toBeNull()
    expect(clinicId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    )
    const seeded = await db().admin.query<{
      clinic_name: string
      branch_count: string
      owner_count: string
      provider_name: string | null
    }>(
      "SELECT c.name AS clinic_name, (SELECT count(*)::text FROM branches b WHERE b.clinic_id = c.id) AS branch_count, (SELECT count(*)::text FROM memberships m WHERE m.clinic_id = c.id AND m.user_id = $2 AND m.role = 'owner') AS owner_count, (SELECT p.display_name FROM providers p WHERE p.clinic_id = c.id AND p.user_id = $2) AS provider_name FROM clinics c WHERE c.id = $1",
      [clinicId, userId],
    )
    expect(seeded.rows).toEqual([
      {
        clinic_name: registration.clinicName,
        branch_count: "1",
        owner_count: "1",
        provider_name: registration.name.trim(),
      },
    ])
    const account = await db().admin.query<{ password: string }>(
      "SELECT password FROM accounts WHERE user_id = $1 AND provider_id = 'credential'",
      [userId],
    )
    expect(account.rows[0]?.password).not.toBe(password)

    // The token is spent: it cannot make another owner, even after a restart.
    const restarted = createApp({ logger: () => {}, auth: setup() })
    for (const target of [app, restarted]) {
      const second = await request(target, "/v1/auth/register-owner", {
        ...registration,
        email: "second-owner@example.test",
        clinicSlug: "second-clinic",
      })
      expect(second.status).toBe(403)
    }

    const newToken = "synthetic-second-bootstrap-token"
    const renewed = createApp({
      logger: () => {},
      auth: setup({
        config: {
          trustedOrigin: origin,
          secret: "synthetic-auth-secret-with-32-characters",
          bootstrapToken: newToken,
        },
      }),
    })
    const duplicate = await request(
      renewed,
      "/v1/auth/register-owner",
      { ...registration, email: "fresh-owner@example.test" },
      { bootstrap: newToken },
    )
    const strayUser = await db().admin.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM users WHERE email = $1",
      ["fresh-owner@example.test"],
    )
    expect(duplicate.status).toBe(409)
    expect(strayUser.rows[0]?.count).toBe("0")
    // A failed registration does not spend the token, so this is a conflict
    // again and not a refusal.
    const duplicateEmail = await request(
      renewed,
      "/v1/auth/register-owner",
      { ...registration, clinicSlug: "demo-b" },
      { bootstrap: newToken },
    )
    expect(duplicateEmail.status).toBe(409)
    const strayClinic = await db().admin.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM clinics WHERE slug = $1",
      ["demo-b"],
    )
    expect(strayClinic.rows[0]?.count).toBe("0")

    const signedIn = await request(
      app,
      "/v1/auth/sign-in",
      { email, password },
      { bootstrap: null },
    )
    const cookie = signedIn.headers.get("set-cookie")
    expect(signedIn.status).toBe(200)
    expect(cookie).toContain("session_token=")
    if (cookie === null) throw new Error("Expected a session cookie")
    const sessionCookie = cookie.split(";", 1)[0]
    if (sessionCookie === undefined)
      throw new Error("Expected a session cookie")
    const session = await app.request("/v1/auth/session", {
      headers: { cookie: sessionCookie },
    })
    expect((await session.json()).data).toMatchObject({
      clinicIds: [clinicId],
      memberships: [
        { clinicId, clinicName: registration.clinicName, role: "owner" },
      ],
    })
    await db().admin.query(
      "UPDATE clinics SET deleted_at = now() WHERE id = $1",
      [clinicId],
    )
    const removed = await app.request("/v1/auth/session", {
      headers: { cookie: sessionCookie },
    })
    expect((await removed.json()).data.memberships).toEqual([])
    const signedOut = await request(app, "/v1/auth/sign-out", undefined, {
      bootstrap: null,
      cookie: sessionCookie,
    })
    expect(signedOut.status).toBe(204)
    expect(signedOut.headers.get("set-cookie")).toContain("session_token=")
    expect(
      (
        await app.request("/v1/auth/session", {
          headers: { cookie: sessionCookie },
        })
      ).status,
    ).toBe(401)
  })

  it("writes nothing to the console when a sign-in fails", async () => {
    const written: unknown[][] = []
    const spies = (["log", "info", "warn", "error", "debug"] as const).map(
      (method) =>
        vi.spyOn(console, method).mockImplementation((...args) => {
          written.push(args)
        }),
    )
    try {
      for (const address of [email, "nobody@example.test"]) {
        const response = await request(
          app,
          "/v1/auth/sign-in",
          { email: address, password: "Synthetic-wrong-password" },
          { bootstrap: null },
        )
        expect(response.status).toBe(401)
      }
    } finally {
      for (const spy of spies) spy.mockRestore()
    }
    expect(written).toEqual([])
  })

  it("rate limits the sixth bad sign-in attempt in a 15-minute window", async () => {
    const limited = createApp({
      logger: () => {},
      auth: setup({ clock: () => 10_000 }),
    })
    // A fresh identity: earlier successful sign-ins in this file count toward
    // the pair quota, so this case needs an address with no prior attempts.
    const limitEmail = [
      "rate-limit",
      String.fromCharCode(64),
      "example.test",
    ].join("")
    const statuses: number[] = []
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const response = await request(
        limited,
        "/v1/auth/sign-in",
        { email: limitEmail, password: "Synthetic-wrong-password" },
        { bootstrap: null },
      )
      statuses.push(response.status)
    }
    expect(statuses).toEqual([401, 401, 401, 401, 401, 429])
  })
})

describe("bounded per-peer limiter", () => {
  const clock = () => 10_000

  it("does not let one peer's many sign-in emails block another peer", () => {
    const limiter = createLimiter(clock)
    let refused = 0
    for (let index = 0; index < 1100; index += 1) {
      try {
        limiter.attempt(
          "sign-in",
          `flood-${index}${String.fromCharCode(64)}x.test`,
          "peer-a",
        )
      } catch {
        refused += 1
      }
    }
    expect(refused).toBeGreaterThan(0)
    expect(() =>
      limiter.attempt(
        "sign-in",
        `victim${String.fromCharCode(64)}x.test`,
        "peer-b",
      ),
    ).not.toThrow()
    expect(() =>
      limiter.attempt(
        "sign-in",
        `fresh${String.fromCharCode(64)}x.test`,
        "peer-a",
      ),
    ).toThrow("RATE_LIMITED")
  })

  it("does not let a peer reset its own limit by flooding", () => {
    const limiter = createLimiter(clock)
    const victim = `victim${String.fromCharCode(64)}x.test`
    for (let attempt = 0; attempt < 5; attempt += 1) {
      limiter.attempt("sign-in", victim, "peer-p")
    }
    expect(() => limiter.attempt("sign-in", victim, "peer-p")).toThrow(
      "RATE_LIMITED",
    )
    for (let peer = 0; peer < 4; peer += 1) {
      for (let index = 0; index < 256; index += 1) {
        limiter.attempt("sign-in", `o${peer}-${index}`, `peer-${peer}`)
      }
    }
    for (let index = 0; index < 300; index += 1) {
      try {
        limiter.attempt("sign-in", `p-${index}`, "peer-p")
      } catch {
        // Expected once peer-p reaches its own key cap.
      }
    }
    expect(() => limiter.attempt("sign-in", victim, "peer-p")).toThrow(
      "RATE_LIMITED",
    )
  })

  it("keeps the table bounded across many peers", () => {
    const limiter = createLimiter(clock)
    for (let peer = 0; peer < 20; peer += 1) {
      for (let index = 0; index < 256; index += 1) {
        limiter.attempt("sign-in", `p${peer}-${index}`, `peer-${peer}`)
      }
    }
    expect(limiter.size()).toBeLessThanOrEqual(1024)
  })
})
