import { eq } from "drizzle-orm"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import {
  account,
  accounts,
  session,
  sessions,
  user,
  users,
  verification,
  verifications,
} from "../src/schema/auth.ts"
import { clinics } from "../src/schema/locations.ts"
import {
  createTestDatabase,
  getSqlState,
  type TestDatabase,
} from "./database.ts"

const USER_ID = "018f0f0f-0000-7000-8000-000000001001"
const MISSING_USER_ID = "018f0f0f-0000-7000-8000-000000001099"
const ACCOUNT_ID = "018f0f0f-0000-7000-8000-000000001101"
const ACCOUNT_DUP_ID = "018f0f0f-0000-7000-8000-000000001102"
const ACCOUNT_ORPHAN_ID = "018f0f0f-0000-7000-8000-000000001103"
const SESSION_ID = "018f0f0f-0000-7000-8000-000000001201"
const SESSION_DUP_ID = "018f0f0f-0000-7000-8000-000000001202"
const VERIFICATION_ID = "018f0f0f-0000-7000-8000-000000001301"

const USER_EMAIL = `auth-test${String.fromCharCode(64)}example.test`
const SESSION_TOKEN_FIXTURE = "synthetic-session-token-placeholder"
const PASSWORD_FIXTURE = "synthetic-password-hash-placeholder"
const VERIFICATION_VALUE_FIXTURE = "synthetic-verification-value-placeholder"
const EXPIRES_AT = new Date("2026-12-24T09:00:00.000Z")

describe("Better Auth global tables schema and role isolation", () => {
  let testDb: TestDatabase

  beforeAll(async () => {
    testDb = await createTestDatabase()

    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")

      await tx.orm.insert(users).values({
        id: USER_ID,
        name: "مستخدم مصادقة تجريبي",
        email: USER_EMAIL,
      })

      await tx.orm.insert(accounts).values({
        id: ACCOUNT_ID,
        userId: USER_ID,
        accountId: USER_ID,
        providerId: "credential",
        password: PASSWORD_FIXTURE,
      })

      await tx.orm.insert(sessions).values({
        id: SESSION_ID,
        userId: USER_ID,
        token: SESSION_TOKEN_FIXTURE,
        expiresAt: EXPIRES_AT,
        ipAddress: "127.0.0.1",
        userAgent: "synthetic-test-agent",
      })

      await tx.orm.insert(verifications).values({
        id: VERIFICATION_ID,
        identifier: USER_EMAIL,
        value: VERIFICATION_VALUE_FIXTURE,
        expiresAt: EXPIRES_AT,
      })
    })
  })

  afterAll(async () => {
    await testDb?.close()
  })

  it("exposes Better Auth adapter aliases with Date mapping on global tables", async () => {
    expect(user).toBe(users)
    expect(session).toBe(sessions)
    expect(account).toBe(accounts)
    expect(verification).toBe(verifications)

    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")

      const userRows = await tx.orm.select().from(users)
      const accountRows = await tx.orm.select().from(accounts)
      const sessionRows = await tx.orm.select().from(sessions)
      const verificationRows = await tx.orm.select().from(verifications)

      expect(userRows).toHaveLength(1)
      expect(accountRows).toHaveLength(1)
      expect(sessionRows).toHaveLength(1)
      expect(verificationRows).toHaveLength(1)

      expect(sessionRows[0]?.expiresAt).toBeInstanceOf(Date)
      expect(sessionRows[0]?.createdAt).toBeInstanceOf(Date)
      expect(accountRows[0]?.createdAt).toBeInstanceOf(Date)
      expect(verificationRows[0]?.expiresAt).toBeInstanceOf(Date)
    })
  })

  it("verifies clinic_auth is non-owner, has no RLS policies on global auth tables, and holds only CRUD grants", async () => {
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")

      for (const tableName of [
        "users",
        "sessions",
        "accounts",
        "verifications",
      ] as const) {
        const qualified = `public.${tableName}`
        const meta = await tx.query<{
          current_user: string
          rolsuper: boolean
          rolbypassrls: boolean
          table_owner: string
          row_security_active: boolean
          can_select: boolean
          can_insert: boolean
          can_update: boolean
          can_delete: boolean
          can_truncate: boolean
        }>(
          `SELECT
             current_user AS current_user,
             r.rolsuper AS rolsuper,
             r.rolbypassrls AS rolbypassrls,
             c.relowner::regrole::text AS table_owner,
             row_security_active($1::regclass) AS row_security_active,
             has_table_privilege('clinic_auth', $1::regclass, 'SELECT') AS can_select,
             has_table_privilege('clinic_auth', $1::regclass, 'INSERT') AS can_insert,
             has_table_privilege('clinic_auth', $1::regclass, 'UPDATE') AS can_update,
             has_table_privilege('clinic_auth', $1::regclass, 'DELETE') AS can_delete,
             has_table_privilege('clinic_auth', $1::regclass, 'TRUNCATE') AS can_truncate
           FROM pg_roles r
           CROSS JOIN pg_class c
           WHERE r.rolname = current_user
             AND c.oid = $1::regclass`,
          [qualified],
        )

        expect(meta.rows[0]).toMatchObject({
          current_user: "clinic_auth",
          rolsuper: false,
          rolbypassrls: false,
          row_security_active: false,
          can_select: true,
          can_insert: true,
          can_update: true,
          can_delete: true,
          can_truncate: false,
        })
        expect(meta.rows[0]?.table_owner).not.toBe("clinic_auth")
      }
    })
  })

  it("rejects duplicate session token with 23505", async () => {
    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_auth")
        await tx.orm.insert(sessions).values({
          id: SESSION_DUP_ID,
          userId: USER_ID,
          token: SESSION_TOKEN_FIXTURE,
          expiresAt: EXPIRES_AT,
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23505")
  })

  it("rejects duplicate providerId/accountId tuple with 23505", async () => {
    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_auth")
        await tx.orm.insert(accounts).values({
          id: ACCOUNT_DUP_ID,
          userId: USER_ID,
          accountId: USER_ID,
          providerId: "credential",
          password: PASSWORD_FIXTURE,
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23505")
  })

  it("rejects account referencing nonexistent user_id with 23503", async () => {
    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_auth")
        await tx.orm.insert(accounts).values({
          id: ACCOUNT_ORPHAN_ID,
          userId: MISSING_USER_ID,
          accountId: MISSING_USER_ID,
          providerId: "credential",
          password: PASSWORD_FIXTURE,
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23503")
  })

  it("denies clinic_app SELECT on every global auth table with 42501", async () => {
    for (const runSelect of [
      () =>
        testDb.database.transaction(async (tx) => {
          await tx.setRole("clinic_app")
          await tx.orm.select().from(users)
        }),
      () =>
        testDb.database.transaction(async (tx) => {
          await tx.setRole("clinic_app")
          await tx.orm.select().from(sessions)
        }),
      () =>
        testDb.database.transaction(async (tx) => {
          await tx.setRole("clinic_app")
          await tx.orm.select().from(accounts)
        }),
      () =>
        testDb.database.transaction(async (tx) => {
          await tx.setRole("clinic_app")
          await tx.orm.select().from(verifications)
        }),
    ]) {
      await expect(runSelect()).rejects.toSatisfy(
        (error: unknown) => getSqlState(error) === "42501",
      )
    }
  })

  it("denies clinic_auth SELECT on tenant clinics with 42501", async () => {
    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_auth")
        await tx.orm.select().from(clinics)
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "42501")
  })

  it("cascades user deletion to accounts and sessions while leaving verification intact", async () => {
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      await tx.orm.delete(users).where(eq(users.id, USER_ID))

      expect(await tx.orm.select().from(users)).toHaveLength(0)
      expect(await tx.orm.select().from(accounts)).toHaveLength(0)
      expect(await tx.orm.select().from(sessions)).toHaveLength(0)
      expect(await tx.orm.select().from(verifications)).toHaveLength(1)
    })
  })
})
