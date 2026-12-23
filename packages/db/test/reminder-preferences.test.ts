import { afterAll, beforeAll, describe, expect, it } from "vitest"
import {
  createTestDatabase,
  getSqlState,
  type TestDatabase,
} from "./database.ts"
import {
  verifyAllTenantTables,
  verifyIsolationWithoutRls,
  verifyTenantIsolation,
} from "./isolation.ts"

const A = "018f0f0f-0000-7000-8000-000000000001"
const B = "018f0f0f-0000-7000-8000-000000000002"
const PA = "018f0f0f-0000-7000-8000-000000000101"
const PB = "018f0f0f-0000-7000-8000-000000000102"
const PC = "018f0f0f-0000-7000-8000-000000000103"
const PHONE = "+201012345678"

describe("reminder preferences", () => {
  let db: TestDatabase
  beforeAll(async () => {
    db = await createTestDatabase()
    await db.admin.query(
      "INSERT INTO clinics (id,name,slug) VALUES ($1,'Synthetic A','synthetic-a'),($2,'Synthetic B','synthetic-b')",
      [A, B],
    )
    await db.admin.query(
      "INSERT INTO reminder_preferences (id,clinic_id,phone_e164) VALUES ($1,$2,$5),($3,$4,$5)",
      [PA, A, PB, B, PHONE],
    )
  })
  afterAll(async () => {
    await db?.close()
  })

  it("enforces phone-wide consent isolation", async () => {
    await verifyTenantIsolation(db, {
      table: "reminder_preferences",
      clinicA: A,
      clinicB: B,
      rowIdA: PA,
      rowIdB: PB,
      foreignInsert: { id: PC, clinic_id: B, phone_e164: "+201112345678" },
    })
    await verifyIsolationWithoutRls(db, "reminder_preferences", [PA, PB])
    await verifyAllTenantTables(db)
  })

  it("does not reset consent through soft deletion or STOP", async () => {
    const result = await db.admin.query<{
      opted_in: boolean
      stopped_at: string | null
    }>("SELECT opted_in,stopped_at FROM reminder_preferences WHERE id=$1", [PA])
    expect(result.rows[0]).toEqual({ opted_in: false, stopped_at: null })
    await db.admin.query(
      "UPDATE reminder_preferences SET deleted_at=now() WHERE id=$1",
      [PA],
    )
    await expect(
      db.admin.query(
        "INSERT INTO reminder_preferences (id,clinic_id,phone_e164) VALUES ($1,$2,$3)",
        [PC, A, PHONE],
      ),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23505")
    await expect(
      db.admin.query(
        "UPDATE reminder_preferences SET opted_in=true,stopped_at=now() WHERE id=$1",
        [PA],
      ),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23514")
    await expect(
      db.admin.query(
        "UPDATE reminder_preferences SET phone_e164='bad' WHERE id=$1",
        [PA],
      ),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23514")
  })
})
