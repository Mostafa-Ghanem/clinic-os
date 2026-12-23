import { eq } from "drizzle-orm"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { staffInvitations } from "../src/schema/invitations.ts"
import { clinics } from "../src/schema/locations.ts"
import { memberships, users } from "../src/schema/staff.ts"
import {
  createTestDatabase,
  getSqlState,
  type TestDatabase,
} from "./database.ts"

const CLINIC_A = "018f0f0f-0000-7000-8000-000000000001"
const CLINIC_B = "018f0f0f-0000-7000-8000-000000000002"

const OWNER_A = "018f0f0f-0000-7000-8000-000000002001"
const OWNER_B = "018f0f0f-0000-7000-8000-000000002002"

const MEMBERSHIP_A = "018f0f0f-0000-7000-8000-000000002101"
const MEMBERSHIP_B = "018f0f0f-0000-7000-8000-000000002102"

const INVITATION_A = "018f0f0f-0000-7000-8000-000000002201"
const INVITATION_B = "018f0f0f-0000-7000-8000-000000002202"
const INVITATION_DOCTOR_A = "018f0f0f-0000-7000-8000-000000002203"
const INVITATION_B2 = "018f0f0f-0000-7000-8000-000000002204"
const INVITATION_CROSS_ISSUER = "018f0f0f-0000-7000-8000-000000002205"
const INVITATION_BAD_DIGEST = "018f0f0f-0000-7000-8000-000000002206"
const INVITATION_OWNER_ROLE = "018f0f0f-0000-7000-8000-000000002207"
const INVITATION_USED_REVOKED = "018f0f0f-0000-7000-8000-000000002208"
const INVITATION_BAD_EXPIRY = "018f0f0f-0000-7000-8000-000000002209"
const INVITATION_BAD_USED_TIME = "018f0f0f-0000-7000-8000-000000002210"
const INVITATION_DUP_DIGEST = "018f0f0f-0000-7000-8000-000000002211"

const OWNER_A_EMAIL = `owner-a${String.fromCharCode(64)}example.test`
const OWNER_B_EMAIL = `owner-b${String.fromCharCode(64)}example.test`
const RECEPTIONIST_EMAIL = `receptionist${String.fromCharCode(64)}example.test`
const DOCTOR_EMAIL = `doctor${String.fromCharCode(64)}example.test`

const DIGEST_A = Buffer.alloc(32, 1)
const DIGEST_B = Buffer.alloc(32, 2)
const DIGEST_DOCTOR = Buffer.alloc(32, 3)
const DIGEST_EXTRA = Buffer.alloc(32, 4)

const CREATED_AT = "2026-12-23T09:00:00.000Z"
const ACCEPTED_AT = "2026-12-23T10:00:00.000Z"
const BEFORE_CREATED_AT = "2026-12-23T08:00:00.000Z"
const EXPIRES_AT = "2026-12-24T09:00:00.000Z"

describe("staff_invitations schema, constraints, and tenant isolation", () => {
  let testDb: TestDatabase

  beforeAll(async () => {
    testDb = await createTestDatabase()

    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      await tx.orm.insert(users).values([
        {
          id: OWNER_A,
          name: "مالك تجريبي أ",
          email: OWNER_A_EMAIL,
        },
        {
          id: OWNER_B,
          name: "مالك تجريبي ب",
          email: OWNER_B_EMAIL,
        },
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
      await tx.orm.insert(memberships).values({
        id: MEMBERSHIP_A,
        clinicId: CLINIC_A,
        userId: OWNER_A,
        role: "owner",
        active: true,
      })
      await tx.orm.insert(staffInvitations).values({
        id: INVITATION_A,
        clinicId: CLINIC_A,
        createdAt: CREATED_AT,
        updatedAt: CREATED_AT,
        invitedBy: OWNER_A,
        email: RECEPTIONIST_EMAIL,
        role: "secretary",
        tokenDigest: DIGEST_A,
        expiresAt: EXPIRES_AT,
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
      await tx.orm.insert(memberships).values({
        id: MEMBERSHIP_B,
        clinicId: CLINIC_B,
        userId: OWNER_B,
        role: "owner",
        active: true,
      })
      await tx.orm.insert(staffInvitations).values({
        id: INVITATION_B,
        clinicId: CLINIC_B,
        createdAt: CREATED_AT,
        updatedAt: CREATED_AT,
        invitedBy: OWNER_B,
        email: RECEPTIONIST_EMAIL,
        role: "secretary",
        tokenDigest: DIGEST_B,
        expiresAt: EXPIRES_AT,
      })
    })
  })

  afterAll(async () => {
    await testDb?.close()
  })

  it("verifies clinic_app is non-owner with active RLS and S/I/U-only grants", async () => {
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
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
           row_security_active('public.staff_invitations'::regclass) AS row_security_active,
           has_table_privilege('clinic_app', 'public.staff_invitations'::regclass, 'SELECT') AS can_select,
           has_table_privilege('clinic_app', 'public.staff_invitations'::regclass, 'INSERT') AS can_insert,
           has_table_privilege('clinic_app', 'public.staff_invitations'::regclass, 'UPDATE') AS can_update,
           has_table_privilege('clinic_app', 'public.staff_invitations'::regclass, 'DELETE') AS can_delete,
           has_table_privilege('clinic_app', 'public.staff_invitations'::regclass, 'TRUNCATE') AS can_truncate
         FROM pg_roles r
         CROSS JOIN pg_class c
         WHERE r.rolname = current_user
           AND c.oid = 'public.staff_invitations'::regclass`,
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
        can_truncate: false,
      })
      expect(meta.rows[0]?.table_owner).not.toBe("clinic_app")
    })
  })

  it("reads zero rows unscoped and only clinic A row with Buffer tokenDigest under clinic A", async () => {
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      expect(await tx.orm.select().from(staffInvitations)).toHaveLength(0)
    })

    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_A)

      const rows = await tx.orm.select().from(staffInvitations)
      expect(rows).toHaveLength(1)
      expect(rows[0]?.id).toBe(INVITATION_A)
      expect(Buffer.isBuffer(rows[0]?.tokenDigest)).toBe(true)
      expect(rows[0]?.tokenDigest.equals(DIGEST_A)).toBe(true)
    })
  })

  it("denies B-key INSERT under clinic A with 42501", async () => {
    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(staffInvitations).values({
          id: INVITATION_B2,
          clinicId: CLINIC_B,
          createdAt: CREATED_AT,
          updatedAt: CREATED_AT,
          invitedBy: OWNER_B,
          email: RECEPTIONIST_EMAIL,
          role: "secretary",
          tokenDigest: DIGEST_EXTRA,
          expiresAt: EXPIRES_AT,
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "42501")
  })

  it("returns rowCount 0 when updating clinic B invitation under clinic A", async () => {
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_A)
      const updated = await tx.query(
        "UPDATE public.staff_invitations SET revoked_at = $1 WHERE id = $2",
        [ACCEPTED_AT, INVITATION_B],
      )
      expect(updated.rowCount).toBe(0)
    })
  })

  it("denies DELETE on staff_invitations under clinic A with 42501", async () => {
    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm
          .delete(staffInvitations)
          .where(eq(staffInvitations.id, INVITATION_A))
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "42501")
  })

  it("rejects wrong-tenant issuer membership FK with 23503", async () => {
    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(staffInvitations).values({
          id: INVITATION_CROSS_ISSUER,
          clinicId: CLINIC_A,
          createdAt: CREATED_AT,
          updatedAt: CREATED_AT,
          invitedBy: OWNER_B,
          email: RECEPTIONIST_EMAIL,
          role: "secretary",
          tokenDigest: DIGEST_EXTRA,
          expiresAt: EXPIRES_AT,
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23503")
  })

  it("rejects invalid token_digest length with 23514", async () => {
    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(staffInvitations).values({
          id: INVITATION_BAD_DIGEST,
          clinicId: CLINIC_A,
          createdAt: CREATED_AT,
          updatedAt: CREATED_AT,
          invitedBy: OWNER_A,
          email: RECEPTIONIST_EMAIL,
          role: "secretary",
          tokenDigest: Buffer.alloc(16, 1),
          expiresAt: EXPIRES_AT,
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23514")
  })

  it("rejects role owner with 23514", async () => {
    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.query(
          `INSERT INTO public.staff_invitations
             (id, clinic_id, created_at, updated_at, invited_by, email, role, token_digest, expires_at)
           VALUES ($1, $2, $3, $3, $4, $5, 'owner', $6, $7)`,
          [
            INVITATION_OWNER_ROLE,
            CLINIC_A,
            CREATED_AT,
            OWNER_A,
            RECEPTIONIST_EMAIL,
            DIGEST_EXTRA,
            EXPIRES_AT,
          ],
        )
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23514")
  })

  it("rejects simultaneous used_at and revoked_at with 23514", async () => {
    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(staffInvitations).values({
          id: INVITATION_USED_REVOKED,
          clinicId: CLINIC_A,
          createdAt: CREATED_AT,
          updatedAt: CREATED_AT,
          invitedBy: OWNER_A,
          email: RECEPTIONIST_EMAIL,
          role: "secretary",
          tokenDigest: DIGEST_EXTRA,
          expiresAt: EXPIRES_AT,
          usedAt: ACCEPTED_AT,
          revokedAt: ACCEPTED_AT,
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23514")
  })

  it("rejects expires_at <= created_at and used_at < created_at with 23514", async () => {
    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(staffInvitations).values({
          id: INVITATION_BAD_EXPIRY,
          clinicId: CLINIC_A,
          createdAt: CREATED_AT,
          updatedAt: CREATED_AT,
          invitedBy: OWNER_A,
          email: RECEPTIONIST_EMAIL,
          role: "secretary",
          tokenDigest: DIGEST_EXTRA,
          expiresAt: CREATED_AT,
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23514")

    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(staffInvitations).values({
          id: INVITATION_BAD_USED_TIME,
          clinicId: CLINIC_A,
          createdAt: CREATED_AT,
          updatedAt: CREATED_AT,
          invitedBy: OWNER_A,
          email: RECEPTIONIST_EMAIL,
          role: "secretary",
          tokenDigest: DIGEST_EXTRA,
          expiresAt: EXPIRES_AT,
          usedAt: BEFORE_CREATED_AT,
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23514")
  })

  it("rejects duplicate token_digest within clinic A with 23505", async () => {
    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(staffInvitations).values({
          id: INVITATION_DUP_DIGEST,
          clinicId: CLINIC_A,
          createdAt: CREATED_AT,
          updatedAt: CREATED_AT,
          invitedBy: OWNER_A,
          email: DOCTOR_EMAIL,
          role: "doctor",
          tokenDigest: DIGEST_A,
          expiresAt: EXPIRES_AT,
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23505")
  })

  it("accepts a doctor invitation with used_at set in clinic A", async () => {
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_A)

      const inserted = await tx.orm
        .insert(staffInvitations)
        .values({
          id: INVITATION_DOCTOR_A,
          clinicId: CLINIC_A,
          createdAt: CREATED_AT,
          updatedAt: CREATED_AT,
          invitedBy: OWNER_A,
          email: DOCTOR_EMAIL,
          role: "doctor",
          tokenDigest: DIGEST_DOCTOR,
          expiresAt: EXPIRES_AT,
          usedAt: ACCEPTED_AT,
        })
        .returning()

      expect(inserted[0]?.role).toBe("doctor")
      expect(inserted[0]?.usedAt).toBeTruthy()
      expect(inserted[0]?.revokedAt).toBeNull()
    })
  })

  it("exposes cross-tenant rows in disposable negative control when RLS is disabled", async () => {
    await testDb.admin.query(
      "ALTER TABLE public.staff_invitations DISABLE ROW LEVEL SECURITY",
    )
    try {
      await testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        const leaked = await tx.orm
          .select({ id: staffInvitations.id })
          .from(staffInvitations)
          .orderBy(staffInvitations.id)
        expect(leaked.map((row) => row.id)).toEqual([
          INVITATION_A,
          INVITATION_B,
          INVITATION_DOCTOR_A,
        ])
      })
    } finally {
      await testDb.admin.query(
        "ALTER TABLE public.staff_invitations ENABLE ROW LEVEL SECURITY",
      )
    }
  })
})
