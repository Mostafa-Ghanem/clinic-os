import { eq } from "drizzle-orm"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { auditLog } from "../src/schema/audit.ts"
import { clinics } from "../src/schema/locations.ts"
import { memberships, users } from "../src/schema/staff.ts"
import {
  createTestDatabase,
  getSqlState,
  type TestDatabase,
} from "./database.ts"

const CLINIC_A = "018f0f0f-0000-7000-8000-000000000001"
const CLINIC_B = "018f0f0f-0000-7000-8000-000000000002"

const OWNER_A = "018f0f0f-0000-7000-8000-000000000601"
const OWNER_B = "018f0f0f-0000-7000-8000-000000000602"

const MEMBERSHIP_A = "018f0f0f-0000-7000-8000-000000000701"
const MEMBERSHIP_B = "018f0f0f-0000-7000-8000-000000000702"

const ENTITY_A = "018f0f0f-0000-7000-8000-000000000801"
const ENTITY_B = "018f0f0f-0000-7000-8000-000000000802"

const AUDIT_A = "018f0f0f-0000-7000-8000-000000000901"
const AUDIT_B = "018f0f0f-0000-7000-8000-000000000902"
const AUDIT_B2 = "018f0f0f-0000-7000-8000-000000000903"
const AUDIT_CROSS_ACTOR = "018f0f0f-0000-7000-8000-000000000904"
const AUDIT_SYSTEM = "018f0f0f-0000-7000-8000-000000000905"

const OWNER_A_EMAIL = `owner-a${String.fromCharCode(64)}example.test`
const OWNER_B_EMAIL = `owner-b${String.fromCharCode(64)}example.test`

describe("audit_log schema and append-only tenant isolation", () => {
  let testDb: TestDatabase

  beforeAll(async () => {
    testDb = await createTestDatabase()
  })

  afterAll(async () => {
    await testDb?.close()
  })

  it("isolates audit events, enforces actor FK, defaults diff_json, and denies UPDATE/DELETE", async () => {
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
      })
      await tx.orm.insert(auditLog).values({
        id: AUDIT_A,
        clinicId: CLINIC_A,
        actorId: OWNER_A,
        entity: "clinic",
        entityId: ENTITY_A,
        action: "create",
        diffJson: { name: "عيادة تجريبية أ" },
        ip: "127.0.0.1",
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
      })
      await tx.orm.insert(auditLog).values({
        id: AUDIT_B,
        clinicId: CLINIC_B,
        actorId: OWNER_B,
        entity: "clinic",
        entityId: ENTITY_B,
        action: "update",
        diffJson: { name: "عيادة تجريبية ب" },
      })
    })

    // Verify non-owner role, active RLS, and append-only grants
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
           row_security_active('public.audit_log'::regclass) AS row_security_active,
           has_table_privilege('clinic_app', 'public.audit_log'::regclass, 'SELECT') AS can_select,
           has_table_privilege('clinic_app', 'public.audit_log'::regclass, 'INSERT') AS can_insert,
           has_table_privilege('clinic_app', 'public.audit_log'::regclass, 'UPDATE') AS can_update,
           has_table_privilege('clinic_app', 'public.audit_log'::regclass, 'DELETE') AS can_delete,
           has_table_privilege('clinic_app', 'public.audit_log'::regclass, 'TRUNCATE') AS can_truncate
         FROM pg_roles r
         CROSS JOIN pg_class c
         WHERE r.rolname = current_user
           AND c.oid = 'public.audit_log'::regclass`,
      )

      expect(meta.rows[0]).toMatchObject({
        current_user: "clinic_app",
        rolsuper: false,
        rolbypassrls: false,
        row_security_active: true,
        can_select: true,
        can_insert: true,
        can_update: false,
        can_delete: false,
        can_truncate: false,
      })
      expect(meta.rows[0]?.table_owner).not.toBe("clinic_app")
    })

    // Unscoped reads zero rows; scoped A reads only the single create row
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      expect(await tx.orm.select().from(auditLog)).toHaveLength(0)
    })

    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_A)

      const rows = await tx.orm.select().from(auditLog)
      expect(rows).toHaveLength(1)
      expect(rows[0]?.id).toBe(AUDIT_A)
      expect(rows[0]?.action).toBe("create")
    })

    // Under A: B-key insert -> 42501; A-key insert with B-only actor -> 23503
    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(auditLog).values({
          id: AUDIT_B2,
          clinicId: CLINIC_B,
          actorId: OWNER_B,
          entity: "clinic",
          entityId: ENTITY_B,
          action: "delete",
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "42501")

    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(auditLog).values({
          id: AUDIT_CROSS_ACTOR,
          clinicId: CLINIC_A,
          actorId: OWNER_B,
          entity: "clinic",
          entityId: ENTITY_A,
          action: "status_change",
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23503")

    // UPDATE and DELETE under A -> 42501
    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm
          .update(auditLog)
          .set({ entity: "tampered" })
          .where(eq(auditLog.id, AUDIT_A))
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "42501")

    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.delete(auditLog).where(eq(auditLog.id, AUDIT_A))
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "42501")

    // Same-tenant A insert with null actor succeeds and defaults diff_json to {}
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_A)
      const inserted = await tx.orm
        .insert(auditLog)
        .values({
          id: AUDIT_SYSTEM,
          clinicId: CLINIC_A,
          actorId: null,
          entity: "clinic",
          entityId: ENTITY_A,
          action: "status_change",
        })
        .returning()

      expect(inserted[0]?.actorId).toBeNull()
      expect(inserted[0]?.diffJson).toEqual({})
    })

    // Disposable negative control
    await testDb.admin.query(
      "ALTER TABLE public.audit_log DISABLE ROW LEVEL SECURITY",
    )
    try {
      await testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        const leaked = await tx.orm
          .select({ id: auditLog.id })
          .from(auditLog)
          .orderBy(auditLog.id)
        expect(leaked.map((row) => row.id)).toEqual([
          AUDIT_A,
          AUDIT_B,
          AUDIT_SYSTEM,
        ])
      })
    } finally {
      await testDb.admin.query(
        "ALTER TABLE public.audit_log ENABLE ROW LEVEL SECURITY",
      )
    }
  })
})
