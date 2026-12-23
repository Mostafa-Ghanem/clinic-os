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
const TA = "018f0f0f-0000-7000-8000-000000000101"
const TB = "018f0f0f-0000-7000-8000-000000000102"
const TC = "018f0f0f-0000-7000-8000-000000000103"

describe("message templates", () => {
  let db: TestDatabase
  beforeAll(async () => {
    db = await createTestDatabase()
    await db.admin.query(
      "INSERT INTO clinics (id,name,slug) VALUES ($1,'Synthetic A','synthetic-a'),($2,'Synthetic B','synthetic-b')",
      [A, B],
    )
    await db.admin.query(
      "INSERT INTO message_templates (id,clinic_id,kind,locale,body) VALUES ($1,$2,'booking_confirmation','ar','تم الحجز'),($3,$4,'booking_confirmation','ar','تم الحجز')",
      [TA, A, TB, B],
    )
  })
  afterAll(async () => {
    await db?.close()
  })

  it("enforces non-owner isolation and grants", async () => {
    await verifyTenantIsolation(db, {
      table: "message_templates",
      clinicA: A,
      clinicB: B,
      rowIdA: TA,
      rowIdB: TB,
      foreignInsert: {
        id: TC,
        clinic_id: B,
        kind: "reminder_24h",
        locale: "ar",
        body: "تذكير",
      },
    })
    await verifyIsolationWithoutRls(db, "message_templates", [TA, TB])
    await verifyAllTenantTables(db)
  })

  it("rejects invalid content and allows alternate locale and soft-delete reuse", async () => {
    const insert = (
      id: string,
      kind: string,
      locale: string,
      body: string,
      variables: readonly unknown[] = [],
    ) =>
      db.admin.query(
        "INSERT INTO message_templates (id,clinic_id,kind,locale,body,variables) VALUES ($1,$2,$3,$4,$5,$6)",
        [id, A, kind, locale, body, variables],
      )
    for (const [kind, locale, body, variables, code] of [
      ["booking_confirmation", "ar", "again", [], "23505"],
      ["bad", "ar", "text", [], "23514"],
      ["reminder_24h", "fr", "text", [], "23514"],
      ["reminder_24h", "ar", "  ", [], "23514"],
      ["reminder_24h", "ar", "text", [null], "23514"],
    ] as const) {
      await expect(insert(TC, kind, locale, body, variables)).rejects.toSatisfy(
        (error: unknown) => getSqlState(error) === code,
      )
    }
    await insert(TC, "booking_confirmation", "en", "Booked")
    await db.admin.query(
      "UPDATE message_templates SET deleted_at = now() WHERE id = $1",
      [TA],
    )
    await insert(
      "018f0f0f-0000-7000-8000-000000000104",
      "booking_confirmation",
      "ar",
      "حجز جديد",
    )
  })
})
