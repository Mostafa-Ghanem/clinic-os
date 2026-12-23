import type { Database } from "@clinic-os/db/db"
import { clinics } from "@clinic-os/db/schema/locations"
import { createTestDatabase, type TestDatabase } from "@clinic-os/db/test"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"
import { lookupPublished, withPublished } from "./scope.ts"

const CLINIC_A = "11111111-1111-7111-8111-111111111111"
const CLINIC_B = "22222222-2222-7222-8222-222222222222"
const CLINIC_C = "33333333-3333-7333-8333-333333333333"
const CLINIC_D = "44444444-4444-7444-8444-444444444444"

describe("published booking scope", () => {
  let testDb: TestDatabase

  beforeAll(async () => {
    testDb = await createTestDatabase()
  })

  beforeEach(async () => {
    await testDb.admin.query(
      `INSERT INTO clinics (id, name, slug, published, deleted_at)
       VALUES ($1, 'Synthetic Clinic A', 'synthetic-clinic-a', true, NULL),
              ($2, 'Synthetic Clinic B', 'synthetic-clinic-b', true, NULL),
              ($3, 'Synthetic Clinic C', 'synthetic-clinic-c', false, NULL),
              ($4, 'Synthetic Clinic D', 'synthetic-clinic-d', true, now())
       ON CONFLICT (id) DO UPDATE SET
         name = EXCLUDED.name,
         slug = EXCLUDED.slug,
         published = EXCLUDED.published,
         deleted_at = EXCLUDED.deleted_at`,
      [CLINIC_A, CLINIC_B, CLINIC_C, CLINIC_D],
    )
  })

  afterAll(async () => {
    await testDb?.close()
  })

  it("resolves only the exact published slug and returns a scoped projection", async () => {
    await expect(
      lookupPublished(testDb.database, "synthetic-clinic-a"),
    ).resolves.toBe(CLINIC_A)
    await expect(
      lookupPublished(testDb.database, "synthetic-clinic-b"),
    ).resolves.toBe(CLINIC_B)

    const projection = await withPublished(
      testDb.database,
      "synthetic-clinic-a",
      ({ orm }) => orm.select({ name: clinics.name }).from(clinics),
    )

    expect(projection).toEqual([{ name: "Synthetic Clinic A" }])
    expect(JSON.stringify(projection)).not.toContain(CLINIC_A)
  })

  it("hides missing, unpublished, and deleted clinics with the same 404", async () => {
    for (const slug of [
      "missing-clinic",
      "synthetic-clinic-c",
      "synthetic-clinic-d",
    ]) {
      await expect(
        lookupPublished(testDb.database, slug),
      ).rejects.toMatchObject({
        code: "NOT_FOUND",
      })
    }
  })

  it("rechecks publication under lock after the public lookup", async () => {
    let calls = 0
    const database: Database = {
      close: () => testDb.database.close(),
      async transaction(run) {
        const call = calls
        calls += 1
        const result = await testDb.database.transaction(run)
        if (call === 0) {
          await testDb.admin.query(
            "UPDATE clinics SET published = false WHERE id = $1",
            [CLINIC_A],
          )
        }
        return result
      },
    }

    await expect(
      withPublished(database, "synthetic-clinic-a", async () => "unreachable"),
    ).rejects.toMatchObject({ code: "NOT_FOUND" })
    expect(calls).toBe(2)
  })

  it("rolls back callback failures without leaking either scope on reuse", async () => {
    const failure = new Error("synthetic rollback")
    await expect(
      withPublished(testDb.database, "synthetic-clinic-a", async () => {
        throw failure
      }),
    ).rejects.toBe(failure)

    const publicRows = await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_public")
      return tx.orm.select({ id: clinics.id }).from(clinics)
    })
    const appRows = await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      return tx.orm.select({ id: clinics.id }).from(clinics)
    })

    expect(publicRows).toEqual([])
    expect(appRows).toEqual([])
    await expect(
      withPublished(testDb.database, "synthetic-clinic-b", ({ orm }) =>
        orm.select({ name: clinics.name }).from(clinics),
      ),
    ).resolves.toEqual([{ name: "Synthetic Clinic B" }])
  })
})
