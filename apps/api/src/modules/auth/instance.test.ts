import type { Transaction } from "@clinic-os/db/db"
import { createTestDatabase, type TestDatabase } from "@clinic-os/db/test"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import {
  createIdentity,
  type Identity,
  readSession,
  type SignInResult,
  signIn,
  terminate,
} from "./instance.ts"

const fixtureEmail = ["owner-a", String.fromCharCode(64), "example.test"].join(
  "",
)
const fixturePassword = "Synthetic-test-123"
const config = {
  trustedOrigin: "https://clinic.example.test",
  secret: "synthetic-auth-secret-with-32-characters",
}

let testDatabase: TestDatabase | undefined
let identity: Identity

function database(): TestDatabase {
  if (testDatabase === undefined) {
    throw new Error("Test database is not available")
  }
  return testDatabase
}

async function withAuthTransaction<Result>(
  run: (tx: Transaction) => Promise<Result>,
): Promise<Result> {
  return database().database.transaction(async (tx) => {
    await tx.setRole("clinic_auth")
    return run(tx)
  })
}

function cookieHeaders(cookies: readonly string[]): Headers {
  const cookie = cookies[0]?.split(";", 1)[0]
  if (cookie === undefined || cookie.length === 0) {
    throw new Error("Expected a session cookie")
  }
  return new Headers({ cookie })
}

async function signInFixture(): Promise<SignInResult> {
  return withAuthTransaction((tx) =>
    signIn(
      tx,
      config,
      { email: fixtureEmail, password: fixturePassword },
      new Headers({ origin: config.trustedOrigin }),
    ),
  )
}

beforeAll(async () => {
  testDatabase = await createTestDatabase()
  identity = await withAuthTransaction((tx) =>
    createIdentity(tx, config, {
      name: "Synthetic Owner A",
      email: fixtureEmail,
      password: fixturePassword,
    }),
  )
})

afterAll(async () => {
  await testDatabase?.close()
})

describe("transaction-bound Better Auth identity and sessions", () => {
  it("creates a UUIDv7 identity with a hashed password and no signup session", async () => {
    expect(identity.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    )
    expect(identity.email).toBe(fixtureEmail)

    const users = await database().admin.query<{ id: string; email: string }>(
      "SELECT id::text AS id, email FROM users WHERE email = $1",
      [fixtureEmail],
    )
    const accounts = await database().admin.query<{ password: string | null }>(
      "SELECT password FROM accounts WHERE user_id = $1 AND provider_id = 'credential'",
      [identity.id],
    )
    const sessions = await database().admin.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM sessions WHERE user_id = $1",
      [identity.id],
    )

    expect(users.rows).toEqual([{ id: identity.id, email: fixtureEmail }])
    expect(accounts.rows[0]?.password).toBeTruthy()
    expect(accounts.rows[0]?.password).not.toBe(fixturePassword)
    expect(sessions.rows[0]?.count).toBe("0")
  })

  it("signs in with one opaque secure session cookie", async () => {
    const result = await signInFixture()

    expect(result.userId).toBe(identity.id)
    expect(result.cookies).toHaveLength(1)
    expect(result.cookies[0]).toContain("HttpOnly")
    expect(result.cookies[0]).toContain("SameSite=Lax")
    expect(result.cookies[0]).toContain("Secure")
    expect(result.cookies[0]).not.toContain(fixturePassword)
  })

  it("maps a rejected password to 401", async () => {
    await expect(
      withAuthTransaction((tx) =>
        signIn(
          tx,
          config,
          { email: fixtureEmail, password: "Synthetic-wrong-password" },
          new Headers({ origin: config.trustedOrigin }),
        ),
      ),
    ).rejects.toMatchObject({ status: 401 })
  })

  it("reads a valid session and returns null when the cookie is missing", async () => {
    const result = await signInFixture()
    const session = await withAuthTransaction((tx) =>
      readSession(tx, config, cookieHeaders(result.cookies)),
    )
    const missing = await withAuthTransaction((tx) =>
      readSession(tx, config, new Headers()),
    )

    expect(session).toEqual({ userId: identity.id, email: identity.email })
    expect(missing).toBeNull()
  })

  it("terminates the database session and clears the cookie", async () => {
    const result = await signInFixture()
    const ended = await withAuthTransaction((tx) =>
      terminate(tx, config, cookieHeaders(result.cookies)),
    )
    const session = await withAuthTransaction((tx) =>
      readSession(tx, config, cookieHeaders(result.cookies)),
    )

    expect(ended.cookies.length).toBeGreaterThan(0)
    expect(
      ended.cookies.some((cookie) => cookie.includes("session_token=")),
    ).toBe(true)
    expect(session).toBeNull()
  })

  it("rolls back the inserted user and account with the caller transaction", async () => {
    const rollbackEmail = [
      "owner-a-rollback",
      String.fromCharCode(64),
      "example.test",
    ].join("")
    const marker = new Error("rollback fixture")

    await expect(
      withAuthTransaction(async (tx) => {
        await createIdentity(tx, config, {
          name: "Synthetic Rollback Owner",
          email: rollbackEmail,
          password: fixturePassword,
        })
        throw marker
      }),
    ).rejects.toBe(marker)

    const users = await database().admin.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM users WHERE email = $1",
      [rollbackEmail],
    )
    const accounts = await database().admin.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM accounts WHERE account_id = $1",
      [rollbackEmail],
    )

    expect(users.rows[0]?.count).toBe("0")
    expect(accounts.rows[0]?.count).toBe("0")
  })

  it("maps duplicate identity to 409 and preserves the original account", async () => {
    const before = await database().admin.query<{
      id: string
      password: string | null
    }>(
      "SELECT id::text AS id, password FROM accounts WHERE user_id = $1 AND provider_id = 'credential'",
      [identity.id],
    )

    await expect(
      withAuthTransaction((tx) =>
        createIdentity(tx, config, {
          name: "Synthetic Replacement",
          email: fixtureEmail,
          password: "Synthetic-replacement-123",
        }),
      ),
    ).rejects.toMatchObject({ status: 409 })

    const users = await database().admin.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM users WHERE email = $1",
      [fixtureEmail],
    )
    const after = await database().admin.query<{
      id: string
      password: string | null
    }>(
      "SELECT id::text AS id, password FROM accounts WHERE user_id = $1 AND provider_id = 'credential'",
      [identity.id],
    )

    expect(users.rows[0]?.count).toBe("1")
    expect(after.rows).toEqual(before.rows)
  })
})
