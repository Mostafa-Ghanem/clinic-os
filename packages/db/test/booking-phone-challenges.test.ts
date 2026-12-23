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
const CA = "018f0f0f-0000-7000-8000-000000000101"
const CB = "018f0f0f-0000-7000-8000-000000000102"
const CC = "018f0f0f-0000-7000-8000-000000000103"
const PHONE = "+201012345678"
const DIGEST = Buffer.alloc(32, 0xaa)

describe("booking phone challenges", () => {
  let db: TestDatabase
  beforeAll(async () => {
    db = await createTestDatabase()
    await db.admin.query(
      "INSERT INTO clinics (id,name,slug) VALUES ($1,'Synthetic A','synthetic-a'),($2,'Synthetic B','synthetic-b')",
      [A, B],
    )
    await db.admin.query(
      "INSERT INTO booking_phone_challenges (id,clinic_id,phone_e164,secret_digest,expires_at) VALUES ($1,$2,$5,$6,now()+interval '5 minutes'),($3,$4,$5,$6,now()+interval '5 minutes')",
      [CA, A, CB, B, PHONE, DIGEST],
    )
  })
  afterAll(async () => {
    await db?.close()
  })

  it("isolates singleton challenge state", async () => {
    await verifyTenantIsolation(db, {
      table: "booking_phone_challenges",
      clinicA: A,
      clinicB: B,
      rowIdA: CA,
      rowIdB: CB,
      foreignInsert: {
        id: CC,
        clinic_id: B,
        phone_e164: "+201112345678",
        secret_digest: DIGEST,
        expires_at: "2030-01-01T00:00:00Z",
      },
    })
    await verifyIsolationWithoutRls(db, "booking_phone_challenges", [CA, CB])
    await verifyAllTenantTables(db)
  })

  it("rejects invalid state and duplicate phone after deletion", async () => {
    for (const [column, value] of [
      ["phone_e164", "bad"],
      ["secret_digest", Buffer.from("short")],
      ["generation", 0],
      ["attempts", 6],
      ["consumed_at", "2030-01-01T00:00:00Z"],
      ["expires_at", "2020-01-01T00:00:00Z"],
      ["locked_until", "2030-01-01T00:00:00Z"],
    ] as const) {
      await expect(
        db.admin.query(
          `UPDATE booking_phone_challenges SET ${column}=$1 WHERE id=$2`,
          [value, CA],
        ),
      ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23514")
    }
    await db.admin.query(
      "UPDATE booking_phone_challenges SET deleted_at=now() WHERE id=$1",
      [CA],
    )
    await expect(
      db.admin.query(
        "INSERT INTO booking_phone_challenges (id,clinic_id,phone_e164,secret_digest,expires_at) VALUES ($1,$2,$3,$4,now()+interval '5 minutes')",
        [CC, A, PHONE, DIGEST],
      ),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23505")
  })
})
