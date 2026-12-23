import { readFile } from "node:fs/promises"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { openPglite } from "../src/db.ts"
import { runMigrations } from "../src/migrate.ts"
import {
  createTestDatabase,
  getSqlState,
  replayMigrations,
  type TestDatabase,
} from "./database.ts"

const CLINIC_A = "018f0f0f-0000-7000-8000-000000000001"
const CLINIC_B = "018f0f0f-0000-7000-8000-000000000002"
const ROLES_MIGRATION_WHEN = 1767225600000

interface JournalFile {
  entries: Array<{ idx: number; when: number; tag: string }>
}

interface RoleRow extends Record<string, unknown> {
  rolname: string
  rolcanlogin: boolean
  rolinherit: boolean
  rolsuper: boolean
  rolcreaterole: boolean
  rolcreatedb: boolean
  rolreplication: boolean
  rolbypassrls: boolean
}

describe("database roles and non-owner RLS bootstrap", () => {
  let testDb: TestDatabase

  beforeAll(async () => {
    testDb = await createTestDatabase()
  })

  afterAll(async () => {
    await testDb?.close()
  })

  it("applies and replays migrations with exact journal metadata", async () => {
    const journalRaw = await readFile(
      new URL("../drizzle/meta/_journal.json", import.meta.url),
      "utf8",
    )
    const journal = JSON.parse(journalRaw) as JournalFile

    const beforeReplay = await testDb.admin.query<{
      created_at: string | number
    }>(
      "SELECT created_at FROM drizzle.__drizzle_migrations ORDER BY created_at ASC",
    )
    expect(beforeReplay.rows).toHaveLength(journal.entries.length)
    expect(
      beforeReplay.rows.filter(
        (row) => Number(row.created_at) === ROLES_MIGRATION_WHEN,
      ),
    ).toHaveLength(1)

    await replayMigrations(testDb)

    const afterReplay = await testDb.admin.query<{
      created_at: string | number
    }>(
      "SELECT created_at FROM drizzle.__drizzle_migrations ORDER BY created_at ASC",
    )
    expect(afterReplay.rows).toHaveLength(journal.entries.length)
    expect(
      afterReplay.rows.filter(
        (row) => Number(row.created_at) === ROLES_MIGRATION_WHEN,
      ),
    ).toHaveLength(1)
  })

  it("provisions least-privilege group roles and schema usage only", async () => {
    const rolesResult = await testDb.admin.query<RoleRow>(
      `SELECT
         rolname,
         rolcanlogin,
         rolinherit,
         rolsuper,
         rolcreaterole,
         rolcreatedb,
         rolreplication,
         rolbypassrls
       FROM pg_roles
       WHERE rolname = ANY($1::text[])
       ORDER BY rolname ASC`,
      [["clinic_app", "clinic_auth", "clinic_public"]],
    )

    expect(rolesResult.rows).toHaveLength(3)
    for (const role of rolesResult.rows) {
      expect(role.rolcanlogin).toBe(false)
      expect(role.rolinherit).toBe(false)
      expect(role.rolsuper).toBe(false)
      expect(role.rolcreaterole).toBe(false)
      expect(role.rolcreatedb).toBe(false)
      expect(role.rolreplication).toBe(false)
      expect(role.rolbypassrls).toBe(false)
    }

    const schemaPrivileges = await testDb.admin.query<{
      public_create: boolean
      app_usage: boolean
      app_create: boolean
      auth_usage: boolean
      auth_create: boolean
      public_role_usage: boolean
      public_role_create: boolean
    }>(
      `SELECT
         has_schema_privilege('public', 'public', 'CREATE') AS public_create,
         has_schema_privilege('clinic_app', 'public', 'USAGE') AS app_usage,
         has_schema_privilege('clinic_app', 'public', 'CREATE') AS app_create,
         has_schema_privilege('clinic_auth', 'public', 'USAGE') AS auth_usage,
         has_schema_privilege('clinic_auth', 'public', 'CREATE') AS auth_create,
         has_schema_privilege('clinic_public', 'public', 'USAGE') AS public_role_usage,
         has_schema_privilege('clinic_public', 'public', 'CREATE') AS public_role_create`,
    )

    expect(schemaPrivileges.rows[0]).toEqual({
      public_create: false,
      app_usage: true,
      app_create: false,
      auth_usage: true,
      auth_create: false,
      public_role_usage: true,
      public_role_create: false,
    })

    const collidingClient = await openPglite()
    try {
      await collidingClient.query("CREATE ROLE clinic_app SUPERUSER")
      await expect(
        runMigrations({ mode: "pglite", client: collidingClient }),
      ).rejects.toThrow(/incompatible privilege flags/)
    } finally {
      await collidingClient.close()
    }
  })

  it("enforces non-owner RLS, transaction-local scope, rollback, and negative control", async () => {
    await testDb.admin.query(`
      CREATE TABLE public._rls_probe (
        id integer PRIMARY KEY,
        clinic_id uuid NOT NULL,
        val integer NOT NULL
      )
    `)
    await testDb.admin.query(
      "ALTER TABLE public._rls_probe ENABLE ROW LEVEL SECURITY",
    )
    await testDb.admin.query(
      "ALTER TABLE public._rls_probe FORCE ROW LEVEL SECURITY",
    )
    await testDb.admin.query(`
      CREATE POLICY tenant_isolation ON public._rls_probe
        FOR ALL TO clinic_app
        USING (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid)
        WITH CHECK (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid)
    `)
    await testDb.admin.query(
      "GRANT SELECT, INSERT, UPDATE ON public._rls_probe TO clinic_app",
    )

    try {
      await testDb.admin.query(
        "INSERT INTO public._rls_probe (id, clinic_id, val) VALUES (1, $1, 1), (2, $2, 2)",
        [CLINIC_A, CLINIC_B],
      )

      await testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        const meta = await tx.query<{
          current_user: string
          session_user: string
          rolsuper: boolean
          rolbypassrls: boolean
          table_owner: string
          row_security_active: boolean
          server_version_num: number
        }>(
          `SELECT
             current_user AS current_user,
             session_user AS session_user,
             r.rolsuper AS rolsuper,
             r.rolbypassrls AS rolbypassrls,
             c.relowner::regrole::text AS table_owner,
             row_security_active('public._rls_probe'::regclass) AS row_security_active,
             current_setting('server_version_num')::int AS server_version_num
           FROM pg_roles r
           CROSS JOIN pg_class c
           WHERE r.rolname = current_user
             AND c.oid = 'public._rls_probe'::regclass`,
        )

        const info = meta.rows[0]
        expect(info).toBeDefined()
        expect(info?.current_user).toBe("clinic_app")
        expect(info?.table_owner).not.toBe("clinic_app")
        expect(info?.rolsuper).toBe(false)
        expect(info?.rolbypassrls).toBe(false)
        expect(info?.row_security_active).toBe(true)

        if (testDb.mode === "postgres") {
          expect(info?.session_user).toBe("clinic_test_runtime")
          expect(info?.server_version_num).toBeGreaterThanOrEqual(160000)
          expect(info?.server_version_num).toBeLessThan(170000)
        }

        const unscoped = await tx.query<{ count: number }>(
          "SELECT count(*)::int AS count FROM public._rls_probe",
        )
        expect(unscoped.rows[0]?.count).toBe(0)
      })

      await testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)

        const aRows = await tx.query<{ val: number }>(
          "SELECT val FROM public._rls_probe ORDER BY id ASC",
        )
        expect(aRows.rows.map((row) => row.val)).toEqual([1])

        const bUpdate = await tx.query(
          "UPDATE public._rls_probe SET val = 99 WHERE clinic_id = $1",
          [CLINIC_B],
        )
        expect(bUpdate.rowCount).toBe(0)

        const aInsert = await tx.query(
          "INSERT INTO public._rls_probe (id, clinic_id, val) VALUES (3, $1, 3)",
          [CLINIC_A],
        )
        expect(aInsert.rowCount).toBe(1)
      })

      // Missing scope after committed transaction
      await testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        const setting = await tx.query<{ clinic_id: string | null }>(
          "SELECT nullif(current_setting('app.clinic_id', true), '') AS clinic_id",
        )
        expect(setting.rows[0]?.clinic_id).toBeNull()

        const count = await tx.query<{ count: number }>(
          "SELECT count(*)::int AS count FROM public._rls_probe",
        )
        expect(count.rows[0]?.count).toBe(0)
      })

      // B-key INSERT while scoped to A fails with 42501
      await expect(
        testDb.database.transaction(async (tx) => {
          await tx.setRole("clinic_app")
          await tx.setLocal("app.clinic_id", CLINIC_A)
          await tx.query(
            "INSERT INTO public._rls_probe (id, clinic_id, val) VALUES (4, $1, 4)",
            [CLINIC_B],
          )
        }),
      ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "42501")

      // Missing scope after rolled-back transaction
      await testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        const setting = await tx.query<{ clinic_id: string | null }>(
          "SELECT nullif(current_setting('app.clinic_id', true), '') AS clinic_id",
        )
        expect(setting.rows[0]?.clinic_id).toBeNull()

        const count = await tx.query<{ count: number }>(
          "SELECT count(*)::int AS count FROM public._rls_probe",
        )
        expect(count.rows[0]?.count).toBe(0)
      })

      // Driver rollback: insert in A, throw, verify absent
      await expect(
        testDb.database.transaction(async (tx) => {
          await tx.setRole("clinic_app")
          await tx.setLocal("app.clinic_id", CLINIC_A)
          await tx.query(
            "INSERT INTO public._rls_probe (id, clinic_id, val) VALUES (5, $1, 5)",
            [CLINIC_A],
          )
          throw new Error("force rollback")
        }),
      ).rejects.toThrow("force rollback")

      await testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        const rows = await tx.query<{ val: number }>(
          "SELECT val FROM public._rls_probe ORDER BY id ASC",
        )
        expect(rows.rows.map((row) => row.val)).toEqual([1, 3])
      })

      // Negative control: disable RLS on disposable probe and observe cross-tenant leak
      await testDb.admin.query(
        "ALTER TABLE public._rls_probe DISABLE ROW LEVEL SECURITY",
      )
      await testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        const leakedRows = await tx.query<{ val: number }>(
          "SELECT val FROM public._rls_probe ORDER BY id ASC",
        )
        expect(leakedRows.rows.map((row) => row.val)).toEqual([1, 2, 3])
      })
    } finally {
      await testDb.admin.query("DROP TABLE IF EXISTS public._rls_probe")
    }
  })

  it("fails loudly when PostgreSQL mode is requested without admin URL", async () => {
    const previousMode = process.env.CLINIC_TEST_DB_MODE
    const previousUrl = process.env.CLINIC_TEST_ADMIN_URL
    try {
      process.env.CLINIC_TEST_DB_MODE = "postgres"
      delete process.env.CLINIC_TEST_ADMIN_URL
      await expect(createTestDatabase()).rejects.toThrow(
        /CLINIC_TEST_ADMIN_URL/,
      )
    } finally {
      if (previousMode === undefined) {
        delete process.env.CLINIC_TEST_DB_MODE
      } else {
        process.env.CLINIC_TEST_DB_MODE = previousMode
      }
      if (previousUrl === undefined) {
        delete process.env.CLINIC_TEST_ADMIN_URL
      } else {
        process.env.CLINIC_TEST_ADMIN_URL = previousUrl
      }
    }
  })
})
