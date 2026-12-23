import { branches, clinics } from "@clinic-os/db/schema/locations"
import { memberships, users } from "@clinic-os/db/schema/staff"
import { createTestDatabase, type TestDatabase } from "@clinic-os/db/test"
import { eq, sql } from "drizzle-orm"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import type { AppError } from "./http.ts"
import { discoverMemberships, withTenant } from "./tenancy.ts"

const CLINIC_A = "018f0f0f-0000-7000-8000-000000000001"
const CLINIC_B = "018f0f0f-0000-7000-8000-000000000002"
const CLINIC_C_INACTIVE = "018f0f0f-0000-7000-8000-000000000003"
const CLINIC_D_DELETED = "018f0f0f-0000-7000-8000-000000000004"

const USER_A = "018f0f0f-0000-7000-8000-00000000d001"
const USER_B = "018f0f0f-0000-7000-8000-00000000d002"

const MEMBERSHIP_A = "018f0f0f-0000-7000-8000-00000000d101"
const MEMBERSHIP_B = "018f0f0f-0000-7000-8000-00000000d102"
const MEMBERSHIP_A_INACTIVE_C = "018f0f0f-0000-7000-8000-00000000d103"
const MEMBERSHIP_A_DELETED_D = "018f0f0f-0000-7000-8000-00000000d104"

const BRANCH_A = "018f0f0f-0000-7000-8000-00000000d201"
const BRANCH_B = "018f0f0f-0000-7000-8000-00000000d202"
const BRANCH_ROLLBACK = "018f0f0f-0000-7000-8000-00000000d203"

const DELETED_AT = "2026-12-23T12:00:00.000Z"
const email = (local: string) =>
  `${local}${String.fromCharCode(64)}example.test`

const isPostgresMode =
  process.env.CLINIC_DB_MODE?.trim() === "postgres" ||
  Boolean(process.env.CLINIC_TEST_ADMIN_URL?.trim())

function createDeferred() {
  let resolve = () => {}
  const promise = new Promise<void>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

describe("API tenant scoping and membership discovery", () => {
  let testDb: TestDatabase

  beforeAll(async () => {
    testDb = await createTestDatabase()

    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      await tx.orm.insert(users).values([
        { id: USER_A, name: "سكرتيرة أ", email: email("tenancy-a") },
        { id: USER_B, name: "طبيب ب", email: email("tenancy-b") },
      ])
    })

    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_A)
      await tx.orm.insert(clinics).values({
        id: CLINIC_A,
        name: "عيادة تجريبية أ",
        slug: "demo-a",
      })
      await tx.orm.insert(branches).values({
        id: BRANCH_A,
        clinicId: CLINIC_A,
        name: "فرع أ",
      })
      await tx.orm.insert(memberships).values({
        id: MEMBERSHIP_A,
        clinicId: CLINIC_A,
        userId: USER_A,
        role: "secretary",
        active: true,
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
      await tx.orm.insert(branches).values({
        id: BRANCH_B,
        clinicId: CLINIC_B,
        name: "فرع ب",
      })
      await tx.orm.insert(memberships).values({
        id: MEMBERSHIP_B,
        clinicId: CLINIC_B,
        userId: USER_B,
        role: "doctor",
        active: true,
      })
    })

    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_C_INACTIVE)
      await tx.orm.insert(clinics).values({
        id: CLINIC_C_INACTIVE,
        name: "عيادة غير نشطة",
        slug: "demo-c",
      })
      await tx.orm.insert(memberships).values({
        id: MEMBERSHIP_A_INACTIVE_C,
        clinicId: CLINIC_C_INACTIVE,
        userId: USER_A,
        role: "doctor",
        active: false,
      })
    })

    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_D_DELETED)
      await tx.orm.insert(clinics).values({
        id: CLINIC_D_DELETED,
        name: "عيادة محذوفة",
        slug: "demo-d",
        deletedAt: DELETED_AT,
      })
      await tx.orm.insert(memberships).values({
        id: MEMBERSHIP_A_DELETED_D,
        clinicId: CLINIC_D_DELETED,
        userId: USER_A,
        role: "secretary",
        active: true,
      })
    })
  })

  afterAll(async () => {
    await testDb?.close()
  })

  it("scopes A to secretary role, exposes only {clinicId,userId,role,orm} without role-switch, and reads only A", async () => {
    const result = await withTenant(
      testDb.database,
      CLINIC_A,
      USER_A,
      async (scope) => {
        expect(scope.clinicId).toBe(CLINIC_A)
        expect(scope.userId).toBe(USER_A)
        expect(scope.role).toBe("secretary")
        expect(Object.keys(scope).sort()).toEqual([
          "clinicId",
          "orm",
          "role",
          "userId",
        ])

        const visibleBranches = await scope.orm.select().from(branches)
        return visibleBranches.map((row) => row.id)
      },
    )

    expect(result).toEqual([BRANCH_A])
  })

  it("rejects cross-clinic access (A -> clinic B) with 403", async () => {
    await expect(
      withTenant(testDb.database, CLINIC_B, USER_A, async () => "unreachable"),
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      status: 403,
    } satisfies Partial<AppError>)
  })

  it("rejects inactive membership with 403", async () => {
    await expect(
      withTenant(
        testDb.database,
        CLINIC_C_INACTIVE,
        USER_A,
        async () => "unreachable",
      ),
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      status: 403,
    } satisfies Partial<AppError>)
  })

  it("rejects soft-deleted clinic with 403", async () => {
    await expect(
      withTenant(
        testDb.database,
        CLINIC_D_DELETED,
        USER_A,
        async () => "unreachable",
      ),
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      status: 403,
    } satisfies Partial<AppError>)
  })

  it("rejects malformed clinic ID with 400 and invalid session user ID with 401", async () => {
    await expect(
      withTenant(testDb.database, "not-a-uuid", USER_A, async () => "no"),
    ).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      status: 400,
    } satisfies Partial<AppError>)

    await expect(
      withTenant(testDb.database, CLINIC_A, "missing-user", async () => "no"),
    ).rejects.toMatchObject({
      code: "UNAUTHENTICATED",
      status: 401,
    } satisfies Partial<AppError>)

    await expect(
      discoverMemberships(testDb.database, "missing-user"),
    ).rejects.toMatchObject({
      code: "UNAUTHENTICATED",
      status: 401,
    } satisfies Partial<AppError>)
  })

  it("discovers only active memberships for A sorted by clinicId without names", async () => {
    await testDb.admin.query(
      "UPDATE public.memberships SET deleted_at = $1 WHERE id = $2",
      [DELETED_AT, MEMBERSHIP_A_DELETED_D],
    )
    try {
      const found = await discoverMemberships(testDb.database, USER_A)
      expect(found).toEqual([{ clinicId: CLINIC_A, role: "secretary" }])
      expect(Object.keys(found[0] ?? {}).sort()).toEqual(["clinicId", "role"])
    } finally {
      await testDb.admin.query(
        "UPDATE public.memberships SET deleted_at = NULL WHERE id = $1",
        [MEMBERSHIP_A_DELETED_D],
      )
    }
  })

  it("rolls back writes on thrown callback and leaves zero scope after rollback and commit", async () => {
    await expect(
      withTenant(testDb.database, CLINIC_A, USER_A, async (scope) => {
        await scope.orm.insert(branches).values({
          id: BRANCH_ROLLBACK,
          clinicId: CLINIC_A,
          name: "فرع متراجع",
        })
        throw new Error("force rollback")
      }),
    ).rejects.toThrow("force rollback")

    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      const clinicSetting = await tx.query<{ val: string | null }>(
        "SELECT nullif(current_setting('app.clinic_id', true), '') AS val",
      )
      const userSetting = await tx.query<{ val: string | null }>(
        "SELECT nullif(current_setting('app.user_id', true), '') AS val",
      )
      expect(clinicSetting.rows[0]?.val).toBeNull()
      expect(userSetting.rows[0]?.val).toBeNull()
      expect(await tx.orm.select().from(branches)).toHaveLength(0)
    })

    await withTenant(testDb.database, CLINIC_A, USER_A, async (scope) => {
      const rolledBack = await scope.orm
        .select()
        .from(branches)
        .where(eq(branches.id, BRANCH_ROLLBACK))
      expect(rolledBack).toHaveLength(0)
    })

    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      const clinicSetting = await tx.query<{ val: string | null }>(
        "SELECT nullif(current_setting('app.clinic_id', true), '') AS val",
      )
      expect(clinicSetting.rows[0]?.val).toBeNull()
      expect(await tx.orm.select().from(branches)).toHaveLength(0)
    })
  })

  it.skipIf(!isPostgresMode)(
    "runs concurrent A and B role transactions on separate physical PIDs and cleans up reused runtime connections (postgres CI only)",
    async () => {
      const aIn = createDeferred()
      const bIn = createDeferred()
      const release = createDeferred()
      let pidA = 0
      let pidB = 0

      const [resA, resB] = await Promise.all([
        withTenant(testDb.database, CLINIC_A, USER_A, async (scope) => {
          const pidRes = await scope.orm.execute(
            sql`SELECT pg_backend_pid() AS pid`,
          )
          pidA = Number(
            (pidRes[0] as { pid?: number | string } | undefined)?.pid ?? 0,
          )
          aIn.resolve()
          await bIn.promise
          await release.promise
          const rows = await scope.orm.select().from(branches)
          return {
            role: scope.role,
            branchIds: rows.map((row) => row.id),
          }
        }),
        withTenant(testDb.database, CLINIC_B, USER_B, async (scope) => {
          const pidRes = await scope.orm.execute(
            sql`SELECT pg_backend_pid() AS pid`,
          )
          pidB = Number(
            (pidRes[0] as { pid?: number | string } | undefined)?.pid ?? 0,
          )
          bIn.resolve()
          await aIn.promise
          release.resolve()
          const rows = await scope.orm.select().from(branches)
          return {
            role: scope.role,
            branchIds: rows.map((row) => row.id),
          }
        }),
      ])

      expect(pidA).toBeGreaterThan(0)
      expect(pidB).toBeGreaterThan(0)
      expect(pidA).not.toBe(pidB)
      expect(resA).toEqual({ role: "secretary", branchIds: [BRANCH_A] })
      expect(resB).toEqual({ role: "doctor", branchIds: [BRANCH_B] })

      await expect(
        withTenant(testDb.database, CLINIC_A, USER_A, async () => {
          throw new Error("rollback check")
        }),
      ).rejects.toThrow("rollback check")

      await testDb.database.transaction(async (tx) => {
        const beforeSet = await tx.query<{
          current_user: string
          clinic_id: string | null
          user_id: string | null
        }>(
          `SELECT
             current_user AS current_user,
             nullif(current_setting('app.clinic_id', true), '') AS clinic_id,
             nullif(current_setting('app.user_id', true), '') AS user_id`,
        )
        expect(beforeSet.rows[0]).toEqual({
          current_user: "clinic_test_runtime",
          clinic_id: null,
          user_id: null,
        })

        await tx.setRole("clinic_app")
        expect(await tx.orm.select().from(branches)).toHaveLength(0)
      })
    },
  )
})
