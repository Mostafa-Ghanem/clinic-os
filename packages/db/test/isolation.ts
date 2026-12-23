import { expect } from "vitest"
import { getSqlState, type TestDatabase } from "./database.ts"

const IDENTIFIER_PATTERN = /^[a-z][a-z0-9_]*$/

function quoteIdent(identifier: string): string {
  if (!IDENTIFIER_PATTERN.test(identifier)) {
    throw new Error(`Invalid SQL identifier: ${identifier}`)
  }
  return `"${identifier}"`
}

export interface TenantIsolationOptions {
  table: string
  clinicA: string
  clinicB: string
  rowIdA: string
  rowIdB: string
  foreignInsert: Record<string, unknown>
  appendOnly?: boolean
  updateColumn?: string
}

export async function verifyTenantIsolation(
  testDatabase: TestDatabase,
  options: TenantIsolationOptions,
): Promise<void> {
  const tableIdent = quoteIdent(options.table)
  const qualifiedTable = `public.${tableIdent}`
  const tenantColumn = options.table === "clinics" ? "id" : "clinic_id"
  const tenantIdent = quoteIdent(tenantColumn)
  const updateColIdent = quoteIdent(options.updateColumn ?? tenantColumn)

  const insertEntries = Object.entries(options.foreignInsert)
  if (insertEntries.length === 0) {
    throw new Error("foreignInsert must include at least one column")
  }
  const insertCols = insertEntries.map(([col]) => quoteIdent(col)).join(", ")
  const insertPlaceholders = insertEntries
    .map((_, index) => `$${index + 1}`)
    .join(", ")
  const insertValues = insertEntries.map(([, value]) => value)

  // 1. Restricted role, non-owner, no bypass, RLS enabled and forced
  await testDatabase.database.transaction(async (tx) => {
    await tx.setRole("clinic_app")
    const meta = await tx.query<{
      current_user: string
      rolsuper: boolean
      rolbypassrls: boolean
      table_owner: string
      rls_enabled: boolean
      rls_forced: boolean
      row_security_active: boolean
    }>(
      `SELECT
         current_user AS current_user,
         r.rolsuper AS rolsuper,
         r.rolbypassrls AS rolbypassrls,
         c.relowner::regrole::text AS table_owner,
         c.relrowsecurity AS rls_enabled,
         c.relforcerowsecurity AS rls_forced,
         row_security_active(c.oid) AS row_security_active
       FROM pg_roles r
       CROSS JOIN pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE r.rolname = current_user
         AND n.nspname = 'public'
         AND c.relname = $1`,
      [options.table],
    )

    expect(meta.rows[0]).toMatchObject({
      current_user: "clinic_app",
      rolsuper: false,
      rolbypassrls: false,
      rls_enabled: true,
      rls_forced: true,
      row_security_active: true,
    })
    expect(meta.rows[0]?.table_owner).not.toBe("clinic_app")
  })

  // 2. Unfiltered scope A returns exactly rowIdA; no scope returns zero rows
  await testDatabase.database.transaction(async (tx) => {
    await tx.setRole("clinic_app")
    await tx.setLocal("app.clinic_id", options.clinicA)
    const rows = await tx.query<{ id: string }>(
      `SELECT id FROM ${qualifiedTable} ORDER BY id ASC`,
    )
    expect(rows.rows.map((row) => row.id)).toEqual([options.rowIdA])
  })

  await testDatabase.database.transaction(async (tx) => {
    await tx.setRole("clinic_app")
    const rows = await tx.query<{ id: string }>(
      `SELECT id FROM ${qualifiedTable}`,
    )
    expect(rows.rows).toHaveLength(0)
  })

  // 3. Foreign insert under scope A fails 42501
  await expect(
    testDatabase.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", options.clinicA)
      await tx.query(
        `INSERT INTO ${qualifiedTable} (${insertCols}) VALUES (${insertPlaceholders})`,
        insertValues,
      )
    }),
  ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "42501")

  // 4. UPDATE of B row under scope A affects 0 rows (or 42501 if appendOnly)
  if (options.appendOnly) {
    await expect(
      testDatabase.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", options.clinicA)
        await tx.query(
          `UPDATE ${qualifiedTable} SET ${updateColIdent} = ${updateColIdent} WHERE id = $1`,
          [options.rowIdB],
        )
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "42501")
  } else {
    await testDatabase.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", options.clinicA)
      const result = await tx.query(
        `UPDATE ${qualifiedTable} SET ${updateColIdent} = ${updateColIdent} WHERE id = $1`,
        [options.rowIdB],
      )
      expect(result.rowCount).toBe(0)
    })
  }

  // 5. Changing tenant key of A row to B fails 42501
  await expect(
    testDatabase.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", options.clinicA)
      await tx.query(
        `UPDATE ${qualifiedTable} SET ${tenantIdent} = $1 WHERE id = $2`,
        [options.clinicB, options.rowIdA],
      )
    }),
  ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "42501")

  // 6. DELETE under scope A fails 42501
  await expect(
    testDatabase.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", options.clinicA)
      await tx.query(`DELETE FROM ${qualifiedTable} WHERE id = $1`, [
        options.rowIdA,
      ])
    }),
  ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "42501")
}

export async function verifyIsolationWithoutRls(
  testDatabase: TestDatabase,
  table: string,
  ids: readonly string[],
): Promise<void> {
  const qualifiedTable = `public.${quoteIdent(table)}`
  await testDatabase.admin.query(
    `ALTER TABLE ${qualifiedTable} DISABLE ROW LEVEL SECURITY`,
  )
  try {
    await testDatabase.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      const rows = await tx.query<{ id: string }>(
        `SELECT id FROM ${qualifiedTable}`,
      )
      const visibleIds = rows.rows.map((row) => row.id)
      for (const expectedId of ids) {
        expect(visibleIds).toContain(expectedId)
      }
    })
  } finally {
    await testDatabase.admin.query(
      `ALTER TABLE ${qualifiedTable} ENABLE ROW LEVEL SECURITY`,
    )
  }
}

interface TenantCatalogRow extends Record<string, unknown> {
  table_name: string
  rls_enabled: boolean
  rls_forced: boolean
  has_policy: boolean
  policy_roles: string[] | null
  policy_qual: string | null
  policy_with_check: string | null
  app_any_grant: boolean
  public_role_any_grant: boolean
  public_any_grant: boolean
  any_delete_grant: boolean
  any_truncate_grant: boolean
}

export async function verifyAllTenantTables(
  testDatabase: TestDatabase,
): Promise<void> {
  const result = await testDatabase.admin.query<TenantCatalogRow>(
    `SELECT
       c.relname AS table_name,
       c.relrowsecurity AS rls_enabled,
       c.relforcerowsecurity AS rls_forced,
       (p.policyname IS NOT NULL) AS has_policy,
       p.roles::text[] AS policy_roles,
       p.qual AS policy_qual,
       p.with_check AS policy_with_check,
       has_table_privilege('clinic_app', c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER') AS app_any_grant,
       has_table_privilege('clinic_public', c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER') AS public_role_any_grant,
       has_table_privilege('public', c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER') AS public_any_grant,
       (
         has_table_privilege('clinic_app', c.oid, 'DELETE')
         OR has_table_privilege('clinic_auth', c.oid, 'DELETE')
         OR has_table_privilege('clinic_public', c.oid, 'DELETE')
       ) AS any_delete_grant,
       (
         has_table_privilege('clinic_app', c.oid, 'TRUNCATE')
         OR has_table_privilege('clinic_auth', c.oid, 'TRUNCATE')
         OR has_table_privilege('clinic_public', c.oid, 'TRUNCATE')
       ) AS any_truncate_grant
     FROM pg_class c
     JOIN pg_namespace n ON n.oid = c.relnamespace
     LEFT JOIN pg_policies p
       ON p.schemaname = 'public'
      AND p.tablename = c.relname
      AND p.policyname = 'tenant_isolation'
     WHERE n.nspname = 'public'
       AND c.relkind = 'r'
       AND (
         c.relname = 'clinics'
         OR EXISTS (
           SELECT 1
           FROM pg_attribute a
           WHERE a.attrelid = c.oid
             AND a.attname = 'clinic_id'
             AND NOT a.attisdropped
         )
       )
     ORDER BY c.relname ASC`,
  )

  const issues: string[] = []
  for (const row of result.rows) {
    if (row.table_name === "staff_password_resets") {
      if (
        row.app_any_grant ||
        row.public_role_any_grant ||
        row.public_any_grant
      ) {
        issues.push(
          "staff_password_resets must not grant privileges to clinic_app, clinic_public, or PUBLIC",
        )
      }
      continue
    }

    if (!row.rls_enabled || !row.rls_forced) {
      issues.push(`${row.table_name}: RLS must be enabled and forced`)
    }
    if (!row.has_policy) {
      issues.push(`${row.table_name}: missing tenant_isolation policy`)
    } else {
      if (!row.policy_roles?.includes("clinic_app")) {
        issues.push(
          `${row.table_name}: tenant_isolation must target clinic_app`,
        )
      }
      if (!row.policy_qual || !row.policy_with_check) {
        issues.push(
          `${row.table_name}: tenant_isolation must define both USING and WITH CHECK`,
        )
      }
    }
    if (row.any_delete_grant || row.any_truncate_grant) {
      issues.push(
        `${row.table_name}: DELETE and TRUNCATE must not be granted to runtime roles`,
      )
    }
    if (row.public_any_grant) {
      issues.push(`${row.table_name}: PUBLIC must have no table grants`)
    }
  }

  if (issues.length > 0) {
    throw new Error(`Tenant isolation audit failed:\n${issues.join("\n")}`)
  }
}
