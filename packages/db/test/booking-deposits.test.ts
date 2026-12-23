import { afterAll, beforeAll, describe, expect, it } from "vitest"
import {
  createTestDatabase,
  getSqlState,
  type TestDatabase,
} from "./database.ts"
import { verifyAllTenantTables } from "./isolation.ts"

const A = "018f0f0f-0000-7000-8000-000000000001"
const X = "018f0f0f-0000-7000-8000-000000000101"

describe("booking deposits", () => {
  let db: TestDatabase
  beforeAll(async () => {
    db = await createTestDatabase()
    await db.admin.query(
      "INSERT INTO clinics (id,name,slug) VALUES ($1,'Synthetic A','synthetic-a')",
      [A],
    )
  })
  afterAll(async () => {
    await db?.close()
  })

  it("requires a scoped appointment and keeps the deposit capability disabled", async () => {
    const settings = await db.admin.query<{ deposit_piastres: number }>(
      "SELECT deposit_piastres FROM clinics WHERE id=$1",
      [A],
    )
    expect(settings.rows[0]?.deposit_piastres).toBe(0)
    await expect(
      db.admin.query(
        "INSERT INTO booking_deposits (id,clinic_id,appointment_id,provider,idempotency_key,amount_piastres) VALUES ($1,$2,$3,'fake','key',100)",
        [X, A, X],
      ),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23503")
    await verifyAllTenantTables(db)
  })
})
