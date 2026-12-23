import { eq } from "drizzle-orm"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { staffInvitations } from "../src/schema/invitations.ts"
import { clinics } from "../src/schema/locations.ts"
import {
  memberships,
  signInLimits,
  staffPasswordResets,
  users,
} from "../src/schema/staff.ts"
import {
  createTestDatabase,
  getSqlState,
  replayMigrations,
  type TestDatabase,
} from "./database.ts"

const CLINIC_A = "018f0f0f-0000-7000-8000-000000000001"
const CLINIC_B = "018f0f0f-0000-7000-8000-000000000002"

const OWNER_A = "018f0f0f-0000-7000-8000-000000004001"
const DOCTOR_A = "018f0f0f-0000-7000-8000-000000004002"
const OWNER_B = "018f0f0f-0000-7000-8000-000000004003"
const DOCTOR_B = "018f0f0f-0000-7000-8000-000000004004"
const MANAGED_A_USER = "018f0f0f-0000-7000-8000-000000004005"
const UNMANAGED_USER = "018f0f0f-0000-7000-8000-000000004006"

const MEMBERSHIP_OWNER_A = "018f0f0f-0000-7000-8000-000000004101"
const MEMBERSHIP_DOCTOR_A = "018f0f0f-0000-7000-8000-000000004102"
const MEMBERSHIP_OWNER_B = "018f0f0f-0000-7000-8000-000000004103"
const MEMBERSHIP_DOCTOR_B = "018f0f0f-0000-7000-8000-000000004104"
const MEMBERSHIP_MANAGED_A = "018f0f0f-0000-7000-8000-000000004105"
const MEMBERSHIP_MANAGED_B_ACTIVE = "018f0f0f-0000-7000-8000-000000004106"
const MEMBERSHIP_MANAGED_B_INACTIVE = "018f0f0f-0000-7000-8000-000000004107"
const MEMBERSHIP_UNMANAGED_A = "018f0f0f-0000-7000-8000-000000004108"
const MEMBERSHIP_UNMANAGED_B = "018f0f0f-0000-7000-8000-000000004109"

const INVITATION_A = "018f0f0f-0000-7000-8000-000000004201"

const RESET_A_1 = "018f0f0f-0000-7000-8000-000000004301"
const RESET_A_CROSS = "018f0f0f-0000-7000-8000-000000004302"
const RESET_A_2 = "018f0f0f-0000-7000-8000-000000004303"
const RESET_BAD_EXPIRY = "018f0f0f-0000-7000-8000-000000004304"
const RESET_BOTH_SETTLED = "018f0f0f-0000-7000-8000-000000004305"

const DIGEST_1 = Buffer.alloc(32, 11)
const DIGEST_2 = Buffer.alloc(32, 12)
const DIGEST_3 = Buffer.alloc(32, 13)
const DIGEST_4 = Buffer.alloc(32, 14)
const DIGEST_LIMIT_1 = Buffer.alloc(32, 21)
const DIGEST_LIMIT_2 = Buffer.alloc(32, 22)
const DIGEST_LIMIT_3 = Buffer.alloc(32, 23)
const DIGEST_INVITE = Buffer.alloc(32, 31)

const T0 = "2026-12-23T09:00:00.000Z"
const T1 = "2026-12-23T09:15:00.000Z"
const T2 = "2026-12-24T09:00:00.000Z"

const email = (local: string) =>
  `${local}${String.fromCharCode(64)}example.test`

describe("T1-A4 credential tables and clinic-managed identity custody", () => {
  let testDb: TestDatabase

  beforeAll(async () => {
    testDb = await createTestDatabase()

    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      await tx.orm.insert(users).values([
        { id: OWNER_A, name: "مالك أ", email: email("owner-a") },
        { id: DOCTOR_A, name: "طبيب أ", email: email("doctor-a") },
        { id: OWNER_B, name: "مالك ب", email: email("owner-b") },
        { id: DOCTOR_B, name: "طبيب ب", email: email("doctor-b") },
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
      await tx.orm.insert(memberships).values([
        {
          id: MEMBERSHIP_OWNER_A,
          clinicId: CLINIC_A,
          userId: OWNER_A,
          role: "owner",
        },
        {
          id: MEMBERSHIP_DOCTOR_A,
          clinicId: CLINIC_A,
          userId: DOCTOR_A,
          role: "doctor",
        },
      ])
      await tx.orm.insert(staffInvitations).values({
        id: INVITATION_A,
        clinicId: CLINIC_A,
        createdAt: T0,
        updatedAt: T0,
        invitedBy: OWNER_A,
        email: email("invite-a"),
        role: "secretary",
        tokenDigest: DIGEST_INVITE,
        expiresAt: T2,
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
          id: MEMBERSHIP_OWNER_B,
          clinicId: CLINIC_B,
          userId: OWNER_B,
          role: "owner",
        },
        {
          id: MEMBERSHIP_DOCTOR_B,
          clinicId: CLINIC_B,
          userId: DOCTOR_B,
          role: "doctor",
        },
      ])
    })
  })

  afterAll(async () => {
    await testDb?.close()
  })

  it("defaults existing users.managed_clinic_id to null and staff_invitations.managed to false", async () => {
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      const existingUsers = await tx.orm
        .select({ id: users.id, managedClinicId: users.managedClinicId })
        .from(users)
      expect(existingUsers).toHaveLength(4)
      for (const row of existingUsers) {
        expect(row.managedClinicId).toBeNull()
      }
    })

    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_A)
      const inv = await tx.orm.select().from(staffInvitations)
      expect(inv[0]?.managed).toBe(false)
    })
  })

  it("verifies grants, trigger SECURITY DEFINER/search_path/revoke, and role walls on credential tables", async () => {
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      const grants = await tx.query<{
        limits_select: boolean
        limits_insert: boolean
        limits_update: boolean
        limits_delete: boolean
        resets_select: boolean
        resets_insert: boolean
        resets_update: boolean
        resets_delete: boolean
      }>(
        `SELECT
           has_table_privilege('clinic_auth', 'public.sign_in_limits'::regclass, 'SELECT') AS limits_select,
           has_table_privilege('clinic_auth', 'public.sign_in_limits'::regclass, 'INSERT') AS limits_insert,
           has_table_privilege('clinic_auth', 'public.sign_in_limits'::regclass, 'UPDATE') AS limits_update,
           has_table_privilege('clinic_auth', 'public.sign_in_limits'::regclass, 'DELETE') AS limits_delete,
           has_table_privilege('clinic_auth', 'public.staff_password_resets'::regclass, 'SELECT') AS resets_select,
           has_table_privilege('clinic_auth', 'public.staff_password_resets'::regclass, 'INSERT') AS resets_insert,
           has_table_privilege('clinic_auth', 'public.staff_password_resets'::regclass, 'UPDATE') AS resets_update,
           has_table_privilege('clinic_auth', 'public.staff_password_resets'::regclass, 'DELETE') AS resets_delete`,
      )
      expect(grants.rows[0]).toEqual({
        limits_select: true,
        limits_insert: true,
        limits_update: true,
        limits_delete: true,
        resets_select: true,
        resets_insert: true,
        resets_update: true,
        resets_delete: false,
      })

      const fnMeta = await tx.query<{
        prosecdef: boolean
        proconfig: string[] | null
        owner_name: string
        public_exec: boolean
      }>(
        `SELECT
           p.prosecdef AS prosecdef,
           p.proconfig AS proconfig,
           p.proowner::regrole::text AS owner_name,
           has_function_privilege('public', p.oid, 'EXECUTE') AS public_exec
         FROM pg_proc p
         WHERE p.pronamespace = 'public'::regnamespace
           AND p.proname = 'memberships_enforce_managed_clinic_custody'`,
      )
      expect(fnMeta.rows[0]).toMatchObject({
        prosecdef: true,
        proconfig: ["search_path=pg_catalog, pg_temp"],
        public_exec: false,
      })
      expect(fnMeta.rows[0]?.owner_name).not.toBe("clinic_auth")
      expect(fnMeta.rows[0]?.owner_name).not.toBe("clinic_app")
    })

    for (const role of ["clinic_app", "clinic_public"] as const) {
      for (const runCheck of [
        () =>
          testDb.database.transaction(async (tx) => {
            await tx.setRole(role)
            await tx.orm.select().from(staffPasswordResets)
          }),
        () =>
          testDb.database.transaction(async (tx) => {
            await tx.setRole(role)
            await tx.orm.insert(staffPasswordResets).values({
              id: RESET_A_CROSS,
              clinicId: CLINIC_A,
              userId: DOCTOR_A,
              issuedBy: OWNER_A,
              tokenDigest: DIGEST_1,
              createdAt: T0,
              expiresAt: T2,
            })
          }),
        () =>
          testDb.database.transaction(async (tx) => {
            await tx.setRole(role)
            await tx.orm.select().from(signInLimits)
          }),
        () =>
          testDb.database.transaction(async (tx) => {
            await tx.setRole(role)
            await tx.orm.insert(signInLimits).values({
              scope: "client",
              subjectDigest: DIGEST_LIMIT_1,
              windowStart: T0,
              attempts: 1,
              expiresAt: T2,
            })
          }),
      ]) {
        await expect(runCheck()).rejects.toSatisfy(
          (error: unknown) => getSqlState(error) === "42501",
        )
      }
    }
  })

  it("rejects reset for clinic A doctor issued by clinic B owner (23503) and allows reset issued by clinic A owner", async () => {
    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_auth")
        await tx.orm.insert(staffPasswordResets).values({
          id: RESET_A_CROSS,
          clinicId: CLINIC_A,
          userId: DOCTOR_A,
          issuedBy: OWNER_B,
          tokenDigest: DIGEST_2,
          createdAt: T0,
          expiresAt: T2,
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23503")

    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      await tx.orm.insert(staffPasswordResets).values({
        id: RESET_A_1,
        clinicId: CLINIC_A,
        userId: DOCTOR_A,
        issuedBy: OWNER_A,
        tokenDigest: DIGEST_1,
        createdAt: T0,
        expiresAt: T2,
      })
    })
  })

  it("enforces single live reset per user (23505) and allows a new reset once revoked_at is set", async () => {
    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_auth")
        await tx.orm.insert(staffPasswordResets).values({
          id: RESET_A_2,
          clinicId: CLINIC_A,
          userId: DOCTOR_A,
          issuedBy: OWNER_A,
          tokenDigest: DIGEST_2,
          createdAt: T1,
          expiresAt: T2,
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23505")

    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      await tx.orm
        .update(staffPasswordResets)
        .set({ revokedAt: T1 })
        .where(eq(staffPasswordResets.id, RESET_A_1))

      await tx.orm.insert(staffPasswordResets).values({
        id: RESET_A_2,
        clinicId: CLINIC_A,
        userId: DOCTOR_A,
        issuedBy: OWNER_A,
        tokenDigest: DIGEST_2,
        createdAt: T1,
        expiresAt: T2,
      })
    })
  })

  it("rejects reset expires_at = created_at and simultaneous consumed_at + revoked_at with 23514", async () => {
    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_auth")
        await tx.orm.insert(staffPasswordResets).values({
          id: RESET_BAD_EXPIRY,
          clinicId: CLINIC_B,
          userId: DOCTOR_B,
          issuedBy: OWNER_B,
          tokenDigest: DIGEST_3,
          createdAt: T0,
          expiresAt: T0,
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23514")

    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_auth")
        await tx.orm.insert(staffPasswordResets).values({
          id: RESET_BOTH_SETTLED,
          clinicId: CLINIC_B,
          userId: DOCTOR_B,
          issuedBy: OWNER_B,
          tokenDigest: DIGEST_4,
          createdAt: T0,
          expiresAt: T2,
          consumedAt: T1,
          revokedAt: T1,
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23514")
  })

  it("denies DELETE on staff_password_resets for clinic_auth with 42501", async () => {
    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_auth")
        await tx.orm
          .delete(staffPasswordResets)
          .where(eq(staffPasswordResets.id, RESET_A_1))
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "42501")
  })

  it("enforces sign_in_limits PK uniqueness (23505), non-negative attempts (23514), and valid scope (23514)", async () => {
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      await tx.orm.insert(signInLimits).values({
        scope: "client",
        subjectDigest: DIGEST_LIMIT_1,
        windowStart: T0,
        attempts: 1,
        expiresAt: T2,
      })
    })

    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_auth")
        await tx.orm.insert(signInLimits).values({
          scope: "client",
          subjectDigest: DIGEST_LIMIT_1,
          windowStart: T1,
          attempts: 2,
          expiresAt: T2,
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23505")

    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_auth")
        await tx.orm.insert(signInLimits).values({
          scope: "pair",
          subjectDigest: DIGEST_LIMIT_2,
          windowStart: T0,
          attempts: -1,
          expiresAt: T2,
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23514")

    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_auth")
        await tx.query(
          `INSERT INTO public.sign_in_limits
             (scope, subject_digest, window_start, attempts, expires_at)
           VALUES ('account', $1, $2, 1, $3)`,
          [DIGEST_LIMIT_3, T0, T2],
        )
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23514")
  })

  it("binds A-managed user to clinic A and rejects clinic B memberships (active or inactive) with 23514", async () => {
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      await tx.orm.insert(users).values({
        id: MANAGED_A_USER,
        name: "موظف مقيد أ",
        email: email("managed-a"),
        managedClinicId: CLINIC_A,
      })
    })

    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_A)
      await tx.orm.insert(memberships).values({
        id: MEMBERSHIP_MANAGED_A,
        clinicId: CLINIC_A,
        userId: MANAGED_A_USER,
        role: "secretary",
        active: true,
      })
    })

    for (const active of [true, false]) {
      const membershipId = active
        ? MEMBERSHIP_MANAGED_B_ACTIVE
        : MEMBERSHIP_MANAGED_B_INACTIVE
      await expect(
        testDb.database.transaction(async (tx) => {
          await tx.setRole("clinic_app")
          await tx.setLocal("app.clinic_id", CLINIC_B)
          await tx.orm.insert(memberships).values({
            id: membershipId,
            clinicId: CLINIC_B,
            userId: MANAGED_A_USER,
            role: "secretary",
            active,
          })
        }),
      ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23514")
    }
  })

  it("rejects updating a clinic B membership user_id to the A-managed user with 23514", async () => {
    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_B)
        await tx.orm
          .update(memberships)
          .set({ userId: MANAGED_A_USER })
          .where(eq(memberships.id, MEMBERSHIP_DOCTOR_B))
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23514")
  })

  it("allows an unmanaged user to join both clinics A and B", async () => {
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      await tx.orm.insert(users).values({
        id: UNMANAGED_USER,
        name: "مستخدم مشترك",
        email: email("shared-user"),
      })
    })

    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_A)
      await tx.orm.insert(memberships).values({
        id: MEMBERSHIP_UNMANAGED_A,
        clinicId: CLINIC_A,
        userId: UNMANAGED_USER,
        role: "nurse",
      })
    })

    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_B)
      await tx.orm.insert(memberships).values({
        id: MEMBERSHIP_UNMANAGED_B,
        clinicId: CLINIC_B,
        userId: UNMANAGED_USER,
        role: "nurse",
      })
    })
  })

  it("forbids changing users.managed_clinic_id (null->A, A->B, A->null -> 23514) while allowing name updates", async () => {
    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_auth")
        await tx.orm
          .update(users)
          .set({ managedClinicId: CLINIC_A })
          .where(eq(users.id, UNMANAGED_USER))
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23514")

    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_auth")
        await tx.orm
          .update(users)
          .set({ managedClinicId: CLINIC_B })
          .where(eq(users.id, MANAGED_A_USER))
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23514")

    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_auth")
        await tx.orm
          .update(users)
          .set({ managedClinicId: null })
          .where(eq(users.id, MANAGED_A_USER))
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23514")

    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      const updated = await tx.orm
        .update(users)
        .set({ name: "موظف مقيد أ محدث" })
        .where(eq(users.id, MANAGED_A_USER))
        .returning({ name: users.name })
      expect(updated[0]?.name).toBe("موظف مقيد أ محدث")
    })
  })

  it("still denies clinic_app SELECT on users (42501) and replays migrations idempotently", async () => {
    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.orm.select().from(users)
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "42501")

    const before = await testDb.admin.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM drizzle.__drizzle_migrations",
    )
    await replayMigrations(testDb)
    const after = await testDb.admin.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM drizzle.__drizzle_migrations",
    )
    expect(after.rows[0]?.count).toBe(before.rows[0]?.count)
  })
})
