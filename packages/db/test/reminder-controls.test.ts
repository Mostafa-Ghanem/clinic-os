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

describe("reminder controls", () => {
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

  it("defaults to disabled and protects clinic settings by tenant", async () => {
    const defaults = await db.admin.query<{
      reminders_enabled: boolean
      reminder_channel: string
      sms_fallback: boolean
    }>(
      "SELECT reminders_enabled,reminder_channel,sms_fallback FROM clinics WHERE id=$1",
      [A],
    )
    expect(defaults.rows[0]).toEqual({
      reminders_enabled: false,
      reminder_channel: "chat",
      sms_fallback: false,
    })
    await verifyTenantIsolation(db, {
      table: "clinics",
      clinicA: A,
      clinicB: B,
      rowIdA: A,
      rowIdB: B,
      foreignInsert: {
        id: "018f0f0f-0000-7000-8000-000000000003",
        name: "Foreign",
        slug: "foreign-clinic",
      },
      updateColumn: "reminders_enabled",
    })
    await verifyIsolationWithoutRls(db, "clinics", [A, B])
    await verifyAllTenantTables(db)
  })

  it("rejects invalid channel and excludes settings from the public role", async () => {
    await expect(
      db.admin.query(
        "UPDATE clinics SET reminder_channel='email' WHERE id=$1",
        [A],
      ),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23514")
    await expect(
      db.database.transaction(async (tx) => {
        await tx.setRole("clinic_public")
        await tx.setLocal("app.clinic_slug", "synthetic-a")
        await tx.query("SELECT reminders_enabled FROM clinics")
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "42501")
  })
})
