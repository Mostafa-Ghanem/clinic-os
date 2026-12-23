import { afterAll, beforeAll, describe, expect, it } from "vitest"
import {
  createTestDatabase,
  getSqlState,
  type TestDatabase,
} from "./database.ts"

const CLINIC_A = "018f0f0f-0000-7000-8000-000000000001"
const CLINIC_B = "018f0f0f-0000-7000-8000-000000000002"
const CLINIC_C = "018f0f0f-0000-7000-8000-000000000003"
const CLINIC_D = "018f0f0f-0000-7000-8000-000000000004"

async function expectSqlState(
  action: () => Promise<unknown>,
  expected: string,
): Promise<void> {
  try {
    await action()
    throw new Error(`Expected SQLSTATE ${expected}`)
  } catch (error) {
    expect(getSqlState(error)).toBe(expected)
  }
}

describe("published clinic public lookup", () => {
  let testDb: TestDatabase

  beforeAll(async () => {
    testDb = await createTestDatabase()
    await testDb.admin.query(
      `INSERT INTO public.clinics (id, name, slug, published, deleted_at)
       VALUES
         ($1, 'عيادة اختبار ألف', 'public-a', true, NULL),
         ($2, 'عيادة اختبار باء', 'public-b', true, NULL),
         ($3, 'عيادة اختبار جيم', 'private-c', false, NULL),
         ($4, 'عيادة اختبار دال', 'deleted-d', true, '2026-01-01T00:00:00.000Z')`,
      [CLINIC_A, CLINIC_B, CLINIC_C, CLINIC_D],
    )
  })

  afterAll(async () => {
    await testDb?.close()
  })

  it("enables forced RLS with only the documented public columns", async () => {
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_public")
      const metadata = await tx.query<{
        current_user: string
        is_superuser: boolean
        bypasses_rls: boolean
        table_owner: string
        rls_active: boolean
        can_read_id: boolean
        can_read_slug: boolean
        can_read_name: boolean
        can_read_logo_url: boolean
        can_read_public_bio: boolean
        can_read_published: boolean
        can_read_deleted_at: boolean
        can_read_deposit: boolean
        can_update: boolean
      }>(
        `SELECT current_user AS current_user,
                r.rolsuper AS is_superuser,
                r.rolbypassrls AS bypasses_rls,
                c.relowner::regrole::text AS table_owner,
                row_security_active('public.clinics'::regclass) AS rls_active,
                has_column_privilege('clinic_public', 'public.clinics', 'id', 'SELECT') AS can_read_id,
                has_column_privilege('clinic_public', 'public.clinics', 'slug', 'SELECT') AS can_read_slug,
                has_column_privilege('clinic_public', 'public.clinics', 'name', 'SELECT') AS can_read_name,
                has_column_privilege('clinic_public', 'public.clinics', 'logo_url', 'SELECT') AS can_read_logo_url,
                has_column_privilege('clinic_public', 'public.clinics', 'public_bio', 'SELECT') AS can_read_public_bio,
                has_column_privilege('clinic_public', 'public.clinics', 'published', 'SELECT') AS can_read_published,
                has_column_privilege('clinic_public', 'public.clinics', 'deleted_at', 'SELECT') AS can_read_deleted_at,
                has_column_privilege('clinic_public', 'public.clinics', 'deposit_piastres', 'SELECT') AS can_read_deposit,
                has_table_privilege('clinic_public', 'public.clinics', 'UPDATE') AS can_update
         FROM pg_roles r
         CROSS JOIN pg_class c
         WHERE r.rolname = current_user
           AND c.oid = 'public.clinics'::regclass`,
      )

      expect(metadata.rows[0]).toMatchObject({
        current_user: "clinic_public",
        is_superuser: false,
        bypasses_rls: false,
        rls_active: true,
        can_read_id: true,
        can_read_slug: true,
        can_read_name: true,
        can_read_logo_url: true,
        can_read_public_bio: true,
        can_read_published: true,
        can_read_deleted_at: true,
        can_read_deposit: false,
        can_update: false,
      })
      expect(metadata.rows[0]?.table_owner).not.toBe("clinic_public")
    })
  })

  it("returns only an exact published, nondeleted slug", async () => {
    const lookup = (slug: string | null) =>
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_public")
        if (slug !== null) await tx.setLocal("app.clinic_slug", slug)
        return tx.query(
          `SELECT id, slug, name, logo_url, public_bio, published, deleted_at
           FROM public.clinics`,
        )
      })

    const active = await lookup("public-a")
    expect(active.rows).toEqual([
      {
        id: CLINIC_A,
        slug: "public-a",
        name: "عيادة اختبار ألف",
        logo_url: null,
        public_bio: null,
        published: true,
        deleted_at: null,
      },
    ])
    expect((await lookup(null)).rows).toEqual([])
    expect((await lookup("unknown-slug")).rows).toEqual([])
    expect((await lookup("private-c")).rows).toEqual([])
    expect((await lookup("deleted-d")).rows).toEqual([])
  })

  it("denies unapproved columns, patient access, and writes with 42501", async () => {
    const checks: Array<() => Promise<unknown>> = [
      () =>
        testDb.database.transaction(async (tx) => {
          await tx.setRole("clinic_public")
          await tx.query("SELECT * FROM public.clinics")
        }),
      () =>
        testDb.database.transaction(async (tx) => {
          await tx.setRole("clinic_public")
          await tx.query("SELECT deposit_piastres FROM public.clinics")
        }),
      () =>
        testDb.database.transaction(async (tx) => {
          await tx.setRole("clinic_public")
          await tx.query("SELECT * FROM public.patients")
        }),
      () =>
        testDb.database.transaction(async (tx) => {
          await tx.setRole("clinic_public")
          await tx.query("INSERT INTO public.patients DEFAULT VALUES")
        }),
      () =>
        testDb.database.transaction(async (tx) => {
          await tx.setRole("clinic_public")
          await tx.query(
            "UPDATE public.clinics SET published = false WHERE id = $1",
            [CLINIC_A],
          )
        }),
    ]

    for (const check of checks) await expectSqlState(check, "42501")
  })

  it("clears slug scope after rollback and commit and preserves clinic_app isolation", async () => {
    const rollback = new Error("rollback synthetic public scope")
    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_public")
        await tx.setLocal("app.clinic_slug", "public-a")
        throw rollback
      }),
    ).rejects.toBe(rollback)

    for (const expectedSlug of ["public-b", "public-a"] as const) {
      if (expectedSlug === "public-b") {
        await testDb.database.transaction(async (tx) => {
          await tx.setRole("clinic_public")
          const scope = await tx.query<{ clinic_slug: string | null }>(
            "SELECT nullif(current_setting('app.clinic_slug', true), '') AS clinic_slug",
          )
          expect(scope.rows[0]?.clinic_slug ?? null).toBeNull()
          await tx.setLocal("app.clinic_slug", expectedSlug)
        })
      } else {
        await testDb.database.transaction(async (tx) => {
          await tx.setRole("clinic_public")
          const scope = await tx.query<{ clinic_slug: string | null }>(
            "SELECT nullif(current_setting('app.clinic_slug', true), '') AS clinic_slug",
          )
          expect(scope.rows[0]?.clinic_slug ?? null).toBeNull()
        })
      }
    }

    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      expect((await tx.query("SELECT id FROM public.clinics")).rows).toEqual([])
    })
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_A)
      expect((await tx.query("SELECT id FROM public.clinics")).rows).toEqual([
        { id: CLINIC_A },
      ])
    })
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_B)
      expect((await tx.query("SELECT id FROM public.clinics")).rows).toEqual([
        { id: CLINIC_B },
      ])
    })
  })
})
