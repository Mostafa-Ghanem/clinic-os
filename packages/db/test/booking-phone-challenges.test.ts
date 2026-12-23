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

const clinicA = "018f0f0f-0000-7000-8000-000000000001"
const clinicB = "018f0f0f-0000-7000-8000-000000000002"
const rowA = "018f0f0f-0000-7000-8000-000000000101"
const rowB = "018f0f0f-0000-7000-8000-000000000102"
const phone = "+201012345678"
const created = "2026-02-01T00:00:00.000Z"
const expires = "2026-02-01T00:05:00.000Z"
const digest = Buffer.alloc(32, 7)

describe("booking phone challenge schema and isolation", () => {
  let db: TestDatabase
  beforeAll(async () => {
    db = await createTestDatabase()
    await db.admin.query(
      "INSERT INTO public.clinics (id, name, slug) VALUES ($1, 'Synthetic A', 'challenge-a'), ($2, 'Synthetic B', 'challenge-b')",
      [clinicA, clinicB],
    )
    await db.admin.query(
      "INSERT INTO public.booking_phone_challenges (id, clinic_id, phone_e164, secret_digest, created_at, expires_at) VALUES ($1, $2, $3, $4, $5, $6), ($7, $8, $3, $4, $5, $6)",
      [rowA, clinicA, phone, digest, created, expires, rowB, clinicB],
    )
  })
  afterAll(async () => {
    await db?.close()
  })

  it("enforces tenant isolation, restricted grants, and negative control", async () => {
    await verifyTenantIsolation(db, {
      table: "booking_phone_challenges",
      clinicA,
      clinicB,
      rowIdA: rowA,
      rowIdB: rowB,
      foreignInsert: {
        id: "018f0f0f-0000-7000-8000-000000000103",
        clinic_id: clinicB,
        phone_e164: "+201112345678",
        secret_digest: digest,
        created_at: created,
        expires_at: expires,
      },
      updateColumn: "phone_e164",
    })
    await verifyIsolationWithoutRls(db, "booking_phone_challenges", [
      rowA,
      rowB,
    ])
    await verifyAllTenantTables(db)
  })

  it("keeps a clinic phone singleton even after soft deletion", async () => {
    await db.admin.query(
      "UPDATE public.booking_phone_challenges SET deleted_at = $1 WHERE id = $2",
      [created, rowA],
    )
    await expect(
      db.admin.query(
        "INSERT INTO public.booking_phone_challenges (id, clinic_id, phone_e164, secret_digest, created_at, expires_at) VALUES ($1,$2,$3,$4,$5,$6)",
        [
          "018f0f0f-0000-7000-8000-000000000104",
          clinicA,
          phone,
          digest,
          created,
          expires,
        ],
      ),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23505")
  })

  it("rejects malformed state constraints", async () => {
    const cases: Array<{ column: string; value: unknown }> = [
      { column: "phone_e164", value: "+15550000000" },
      { column: "secret_digest", value: Buffer.alloc(31) },
      { column: "generation", value: 0 },
      { column: "attempts", value: 6 },
      { column: "consumed_at", value: created },
      { column: "expires_at", value: created },
      { column: "locked_until", value: expires },
    ]
    for (const { column, value } of cases) {
      await expect(
        db.admin.query(
          `UPDATE public.booking_phone_challenges SET ${column} = $1 WHERE id = $2`,
          [value, rowB],
        ),
      ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23514")
    }
  })
})
