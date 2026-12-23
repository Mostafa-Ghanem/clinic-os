import { eq } from "drizzle-orm"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { clinics } from "../src/schema/locations.ts"
import { memberships, providers, users } from "../src/schema/staff.ts"
import {
  createTestDatabase,
  getSqlState,
  type TestDatabase,
} from "./database.ts"

const CLINIC_A = "018f0f0f-0000-7000-8000-000000000001"
const CLINIC_B = "018f0f0f-0000-7000-8000-000000000002"

const USER_A = "018f0f0f-0000-7000-8000-000000000301"
const USER_B = "018f0f0f-0000-7000-8000-000000000302"
const USER_SYNTHETIC = "018f0f0f-0000-7000-8000-000000000303"
const USER_BAD_EMAIL = "018f0f0f-0000-7000-8000-000000000304"

const MEMBERSHIP_A = "018f0f0f-0000-7000-8000-000000000401"
const MEMBERSHIP_B = "018f0f0f-0000-7000-8000-000000000402"
const MEMBERSHIP_A_INACTIVE_B = "018f0f0f-0000-7000-8000-000000000403"
const MEMBERSHIP_B2 = "018f0f0f-0000-7000-8000-000000000404"
const MEMBERSHIP_DUP_A = "018f0f0f-0000-7000-8000-000000000405"

const PROVIDER_A = "018f0f0f-0000-7000-8000-000000000501"
const PROVIDER_B = "018f0f0f-0000-7000-8000-000000000502"
const PROVIDER_B2 = "018f0f0f-0000-7000-8000-000000000503"
const PROVIDER_CROSS = "018f0f0f-0000-7000-8000-000000000504"

const EMAIL_ONE = `one${String.fromCharCode(64)}example.test`
const EMAIL_TWO = `two${String.fromCharCode(64)}example.test`
const EMAIL_THREE = `three${String.fromCharCode(64)}example.test`
const EMAIL_UPPER = `Upper${String.fromCharCode(64)}example.test`

describe("users, memberships, and providers schema and isolation", () => {
  let testDb: TestDatabase

  beforeAll(async () => {
    testDb = await createTestDatabase()
  })

  afterAll(async () => {
    await testDb?.close()
  })

  it("isolates global users from clinic_app, isolates tenant memberships and providers, and enforces discovery", async () => {
    // Provision synthetic users via clinic_auth
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")

      await tx.orm.insert(users).values([
        {
          id: USER_A,
          name: "طبيب تجريبي أ",
          email: EMAIL_ONE,
        },
        {
          id: USER_B,
          name: "طبيب تجريبي ب",
          email: EMAIL_TWO,
        },
      ])

      const readBack = await tx.orm
        .select({ id: users.id, email: users.email, locale: users.locale })
        .from(users)
        .orderBy(users.id)
      expect(readBack).toEqual([
        { id: USER_A, email: EMAIL_ONE, locale: "ar" },
        { id: USER_B, email: EMAIL_TWO, locale: "ar" },
      ])
    })

    // Seed clinics, memberships, and providers in their respective scoped clinic_app transactions
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_A)

      await tx.orm.insert(clinics).values({
        id: CLINIC_A,
        name: "عيادة تجريبية أ",
        slug: "demo-a",
      })
      await tx.orm.insert(memberships).values({
        id: MEMBERSHIP_A,
        clinicId: CLINIC_A,
        userId: USER_A,
        role: "doctor",
        active: true,
      })
      await tx.orm.insert(providers).values({
        id: PROVIDER_A,
        clinicId: CLINIC_A,
        userId: USER_A,
        displayName: "د. أ",
      })
    })

    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_B)

      await tx.orm.insert(clinics).values({
        id: CLINIC_B,
        name: "عيادة تجريبية ب",
        slug: "demo-b",
      })
      await tx.orm.insert(memberships).values([
        {
          id: MEMBERSHIP_B,
          clinicId: CLINIC_B,
          userId: USER_B,
          role: "doctor",
          active: true,
        },
        {
          id: MEMBERSHIP_A_INACTIVE_B,
          clinicId: CLINIC_B,
          userId: USER_A,
          role: "secretary",
          active: false,
        },
      ])
      await tx.orm.insert(providers).values({
        id: PROVIDER_B,
        clinicId: CLINIC_B,
        userId: USER_B,
        displayName: "د. ب",
      })
    })

    // Role, ownership, active RLS, and privilege assertions
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")

      for (const tableName of ["memberships", "providers"] as const) {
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
        }>(
          `SELECT
             current_user AS current_user,
             r.rolsuper AS rolsuper,
             r.rolbypassrls AS rolbypassrls,
             c.relowner::regrole::text AS table_owner,
             row_security_active($1::regclass) AS row_security_active,
             has_table_privilege('clinic_app', $1::regclass, 'SELECT') AS can_select,
             has_table_privilege('clinic_app', $1::regclass, 'INSERT') AS can_insert,
             has_table_privilege('clinic_app', $1::regclass, 'UPDATE') AS can_update,
             has_table_privilege('clinic_app', $1::regclass, 'DELETE') AS can_delete
           FROM pg_roles r
           CROSS JOIN pg_class c
           WHERE r.rolname = current_user
             AND c.oid = $1::regclass`,
          [qualified],
        )

        expect(meta.rows[0]).toMatchObject({
          current_user: "clinic_app",
          rolsuper: false,
          rolbypassrls: false,
          row_security_active: true,
          can_select: true,
          can_insert: true,
          can_update: true,
          can_delete: false,
        })
        expect(meta.rows[0]?.table_owner).not.toBe("clinic_app")
      }
    })

    // Unscoped clinic_app sees zero memberships and zero providers
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      expect(await tx.orm.select().from(memberships)).toHaveLength(0)
      expect(await tx.orm.select().from(providers)).toHaveLength(0)
    })

    // Scoped A sees only A membership and A provider; updates on B return 0
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_A)

      const visibleMemberships = await tx.orm.select().from(memberships)
      expect(visibleMemberships.map((row) => row.id)).toEqual([MEMBERSHIP_A])

      const visibleProviders = await tx.orm.select().from(providers)
      expect(visibleProviders.map((row) => row.id)).toEqual([PROVIDER_A])

      const updateMembershipB = await tx.query(
        "UPDATE public.memberships SET active = false WHERE id = $1",
        [MEMBERSHIP_B],
      )
      expect(updateMembershipB.rowCount).toBe(0)

      const updateProviderB = await tx.query(
        "UPDATE public.providers SET display_name = 'Tampered' WHERE id = $1",
        [PROVIDER_B],
      )
      expect(updateProviderB.rowCount).toBe(0)
    })

    // B-key INSERT under A fails 42501 on memberships and providers
    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(memberships).values({
          id: MEMBERSHIP_B2,
          clinicId: CLINIC_B,
          userId: USER_SYNTHETIC,
          role: "nurse",
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "42501")

    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(providers).values({
          id: PROVIDER_B2,
          clinicId: CLINIC_B,
          userId: USER_B,
          displayName: "Cross Provider",
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "42501")

    // DELETE denied (42501) on memberships and providers
    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.delete(providers).where(eq(providers.id, PROVIDER_A))
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "42501")

    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.delete(memberships).where(eq(memberships.id, MEMBERSHIP_A))
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "42501")

    // A provider referencing a B-only user fails 23503
    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(providers).values({
          id: PROVIDER_CROSS,
          clinicId: CLINIC_A,
          userId: USER_B,
          displayName: "Invalid Cross-Clinic Provider",
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23503")

    // Cross-role isolation: clinic_app cannot SELECT users; clinic_auth cannot SELECT memberships/providers
    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.orm.select().from(users)
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "42501")

    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_auth")
        await tx.orm.select().from(memberships)
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "42501")

    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_auth")
        await tx.orm.select().from(providers)
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "42501")

    // clinic_auth can insert and read synthetic user; uppercase email rejected with 23514
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      await tx.orm.insert(users).values({
        id: USER_SYNTHETIC,
        name: "مستخدم تجريبي ج",
        email: EMAIL_THREE,
      })
      const fetched = await tx.orm
        .select({ id: users.id, email: users.email })
        .from(users)
        .where(eq(users.id, USER_SYNTHETIC))
      expect(fetched).toEqual([{ id: USER_SYNTHETIC, email: EMAIL_THREE }])
    })

    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_auth")
        await tx.orm.insert(users).values({
          id: USER_BAD_EMAIL,
          name: "مستخدم غير صالح",
          email: EMAIL_UPPER,
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23514")

    // Membership discovery policy checks
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.user_id", USER_A)

      const discovered = await tx.orm
        .select({ id: memberships.id, clinicId: memberships.clinicId })
        .from(memberships)
      expect(discovered).toEqual([{ id: MEMBERSHIP_A, clinicId: CLINIC_A }])
    })

    // Scoped B with USER_A app.user_id: discovery policy grants nothing (A membership is hidden)
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_B)
      await tx.setLocal("app.user_id", USER_A)

      const crossClinicA = await tx.orm
        .select({ id: memberships.id })
        .from(memberships)
        .where(eq(memberships.clinicId, CLINIC_A))
      expect(crossClinicA).toHaveLength(0)
    })

    // Duplicate membership in one clinic fails 23505
    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(memberships).values({
          id: MEMBERSHIP_DUP_A,
          clinicId: CLINIC_A,
          userId: USER_A,
          role: "owner",
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23505")

    // Disposable negative control on providers
    await testDb.admin.query(
      "ALTER TABLE public.providers DISABLE ROW LEVEL SECURITY",
    )
    try {
      await testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        const leaked = await tx.orm
          .select({ id: providers.id })
          .from(providers)
          .orderBy(providers.id)
        expect(leaked.map((row) => row.id)).toEqual([PROVIDER_A, PROVIDER_B])
      })
    } finally {
      await testDb.admin.query(
        "ALTER TABLE public.providers ENABLE ROW LEVEL SECURITY",
      )
    }
  })
})
