import { afterAll, beforeAll, describe, expect, it } from "vitest"
import {
  createTestDatabase,
  getSqlState,
  type TestDatabase,
} from "./database.ts"
import { verifyAllTenantTables } from "./isolation.ts"

const A = "018f0f0f-0000-7000-8000-000000000001"
const B = "018f0f0f-0000-7000-8000-000000000002"
const X = "018f0f0f-0000-7000-8000-000000000101"

describe("booking manage tokens", () => {
  let db: TestDatabase
  beforeAll(async () => {
    db = await createTestDatabase()
    await db.admin.query(
      "INSERT INTO clinics (id,name,slug) VALUES ($1,'Synthetic A','synthetic-a'),($2,'Synthetic B','synthetic-b')",
      [A, B],
    )
  })
  afterAll(async () => {
    await db?.close()
  })

  it("requires scoped appointment references and forced RLS", async () => {
    await expect(
      db.admin.query(
        "INSERT INTO booking_manage_tokens (id,clinic_id,appointment_id,token_digest,expires_at) VALUES ($1,$2,$3,$4,now()+interval '1 day')",
        [X, A, X, Buffer.alloc(32, 0xaa)],
      ),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23503")
    await verifyAllTenantTables(db)
    await db.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      const result = await tx.query("SELECT id FROM booking_manage_tokens")
      expect(result.rows).toEqual([])
    })
  })
})
