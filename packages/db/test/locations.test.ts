import { eq } from "drizzle-orm"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { branches, clinics, rooms } from "../src/schema/locations.ts"
import {
  createTestDatabase,
  getSqlState,
  type TestDatabase,
} from "./database.ts"

const CLINIC_A = "018f0f0f-0000-7000-8000-000000000001"
const CLINIC_B = "018f0f0f-0000-7000-8000-000000000002"
const CLINIC_C = "018f0f0f-0000-7000-8000-000000000003"
const CLINIC_D = "018f0f0f-0000-7000-8000-000000000004"

const BRANCH_A = "018f0f0f-0000-7000-8000-000000000101"
const BRANCH_B = "018f0f0f-0000-7000-8000-000000000102"
const BRANCH_B2 = "018f0f0f-0000-7000-8000-000000000103"
const BRANCH_BAD_COORDS_1 = "018f0f0f-0000-7000-8000-000000000104"
const BRANCH_BAD_COORDS_2 = "018f0f0f-0000-7000-8000-000000000105"

const ROOM_A = "018f0f0f-0000-7000-8000-000000000201"
const ROOM_B = "018f0f0f-0000-7000-8000-000000000202"
const ROOM_B2 = "018f0f0f-0000-7000-8000-000000000203"
const ROOM_CROSS = "018f0f0f-0000-7000-8000-000000000204"

describe("clinics, branches, and rooms schema and isolation", () => {
  let testDb: TestDatabase

  beforeAll(async () => {
    testDb = await createTestDatabase()
  })

  afterAll(async () => {
    await testDb?.close()
  })

  it("seeds A and B in scoped transactions and verifies defaults, RLS, grants, and constraints", async () => {
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_A)

      const insertedClinics = await tx.orm
        .insert(clinics)
        .values({
          id: CLINIC_A,
          name: "عيادة تجريبية أ",
          slug: "demo-a",
        })
        .returning()

      expect(insertedClinics[0]?.currency).toBe("EGP")
      expect(insertedClinics[0]?.countryCode).toBe("EG")
      expect(insertedClinics[0]?.bookingMode).toBe("instant")
      expect(insertedClinics[0]?.depositPiastres).toBe(0)

      await tx.orm.insert(branches).values({
        id: BRANCH_A,
        clinicId: CLINIC_A,
        name: "Default",
      })

      const insertedRooms = await tx.orm
        .insert(rooms)
        .values({
          id: ROOM_A,
          clinicId: CLINIC_A,
          branchId: BRANCH_A,
          name: "Room 1",
          kind: "consultation",
        })
        .returning()

      expect(insertedRooms[0]?.kind).toBe("consultation")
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
        name: "Default",
      })

      await tx.orm.insert(rooms).values({
        id: ROOM_B,
        clinicId: CLINIC_B,
        branchId: BRANCH_B,
        name: "Room 1",
        kind: "consultation",
      })
    })

    // Role, ownership, active RLS, and privilege assertions
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")

      for (const tableName of ["clinics", "branches", "rooms"] as const) {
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
             has_table_privilege('clinic_app', $1::regclass, 'SELECT') AS can_select,
             has_table_privilege('clinic_app', $1::regclass, 'INSERT') AS can_insert,
             has_table_privilege('clinic_app', $1::regclass, 'UPDATE') AS can_update,
             has_table_privilege('clinic_app', $1::regclass, 'DELETE') AS can_delete,
             has_table_privilege('clinic_app', $1::regclass, 'TRUNCATE') AS can_truncate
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
          can_truncate: false,
        })
        expect(meta.rows[0]?.table_owner).not.toBe("clinic_app")
      }
    })

    // Unscoped SELECT returns zero rows for all three tables
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      expect(await tx.orm.select().from(clinics)).toHaveLength(0)
      expect(await tx.orm.select().from(branches)).toHaveLength(0)
      expect(await tx.orm.select().from(rooms)).toHaveLength(0)
    })

    // Scoped A unfiltered SELECT returns only A; UPDATE B returns rowCount 0
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_A)

      const visibleClinics = await tx.orm.select().from(clinics)
      expect(visibleClinics.map((row) => row.id)).toEqual([CLINIC_A])

      const visibleBranches = await tx.orm.select().from(branches)
      expect(visibleBranches.map((row) => row.id)).toEqual([BRANCH_A])

      const visibleRooms = await tx.orm.select().from(rooms)
      expect(visibleRooms.map((row) => row.id)).toEqual([ROOM_A])

      const updateClinicB = await tx.query(
        "UPDATE public.clinics SET name = 'Tampered' WHERE id = $1",
        [CLINIC_B],
      )
      expect(updateClinicB.rowCount).toBe(0)

      const updateBranchB = await tx.query(
        "UPDATE public.branches SET name = 'Tampered' WHERE id = $1",
        [BRANCH_B],
      )
      expect(updateBranchB.rowCount).toBe(0)

      const updateRoomB = await tx.query(
        "UPDATE public.rooms SET name = 'Tampered' WHERE id = $1",
        [ROOM_B],
      )
      expect(updateRoomB.rowCount).toBe(0)
    })

    // B-key / C-key INSERT while scoped A fails 42501 on all three tables
    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(clinics).values({
          id: CLINIC_C,
          name: "عيادة ج",
          slug: "demo-c",
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "42501")

    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(branches).values({
          id: BRANCH_B2,
          clinicId: CLINIC_B,
          name: "Branch B2",
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "42501")

    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(rooms).values({
          id: ROOM_B2,
          clinicId: CLINIC_B,
          branchId: BRANCH_B,
          name: "Room B2",
          kind: "procedure",
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "42501")

    // Cross-tenant FK: A-key room pointing to B's branch fails 23503
    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(rooms).values({
          id: ROOM_CROSS,
          clinicId: CLINIC_A,
          branchId: BRANCH_B,
          name: "Cross Room",
          kind: "other",
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23503")

    // DELETE fails 42501 on all three tables
    for (const deleteTarget of [
      () =>
        testDb.database.transaction(async (tx) => {
          await tx.setRole("clinic_app")
          await tx.setLocal("app.clinic_id", CLINIC_A)
          await tx.orm.delete(rooms).where(eq(rooms.id, ROOM_A))
        }),
      () =>
        testDb.database.transaction(async (tx) => {
          await tx.setRole("clinic_app")
          await tx.setLocal("app.clinic_id", CLINIC_A)
          await tx.orm.delete(branches).where(eq(branches.id, BRANCH_A))
        }),
      () =>
        testDb.database.transaction(async (tx) => {
          await tx.setRole("clinic_app")
          await tx.setLocal("app.clinic_id", CLINIC_A)
          await tx.orm.delete(clinics).where(eq(clinics.id, CLINIC_A))
        }),
    ]) {
      await expect(deleteTarget()).rejects.toSatisfy(
        (error: unknown) => getSqlState(error) === "42501",
      )
    }

    // Duplicate slug under admin fails 23505
    await expect(
      testDb.admin.query(
        "INSERT INTO public.clinics (id, name, slug) VALUES ($1, $2, $3)",
        [CLINIC_D, "عيادة مكررة", "demo-a"],
      ),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23505")

    // Partially null coordinates fail 23514
    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(branches).values({
          id: BRANCH_BAD_COORDS_1,
          clinicId: CLINIC_A,
          name: "Partial Coords 1",
          latitude: "30.044400",
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23514")

    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(branches).values({
          id: BRANCH_BAD_COORDS_2,
          clinicId: CLINIC_A,
          name: "Partial Coords 2",
          longitude: "31.235700",
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23514")

    // Disposable negative control: disable RLS on branches and observe cross-tenant leak
    await testDb.admin.query(
      "ALTER TABLE public.branches DISABLE ROW LEVEL SECURITY",
    )
    try {
      await testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        const leaked = await tx.orm
          .select({ id: branches.id })
          .from(branches)
          .orderBy(branches.id)
        expect(leaked.map((row) => row.id)).toEqual([BRANCH_A, BRANCH_B])
      })
    } finally {
      await testDb.admin.query(
        "ALTER TABLE public.branches ENABLE ROW LEVEL SECURITY",
      )
    }
  })
})
