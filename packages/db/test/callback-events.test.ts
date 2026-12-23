import { afterAll, beforeAll, describe, expect, it } from "vitest"
import {
  createTestDatabase,
  getSqlState,
  type TestDatabase,
} from "./database.ts"
import {
  verifyAllTenantTables,
  verifyIsolationWithoutRls,
} from "./isolation.ts"

const CLINIC_A = "018f0f0f-0000-7000-8000-000000000001"
const CLINIC_B = "018f0f0f-0000-7000-8000-000000000002"
const EVENT_A = "018f0f0f-0000-7000-8000-000000000101"
const EVENT_B = "018f0f0f-0000-7000-8000-000000000102"
const EVENT_C = "018f0f0f-0000-7000-8000-000000000103"

describe("callback events", () => {
  let db: TestDatabase

  beforeAll(async () => {
    db = await createTestDatabase()
    await db.admin.query(
      "INSERT INTO clinics (id,name,slug) VALUES ($1,'Synthetic A','cb-rls-a'),($2,'Synthetic B','cb-rls-b')",
      [CLINIC_A, CLINIC_B],
    )
    await db.admin.query(
      `INSERT INTO callback_events (id,clinic_id,provider,event_id,occurred_at)
       VALUES ($1,$2,'chat','evt-shared','2026-02-01T00:00:00.000Z'),
              ($3,$4,'chat','evt-shared','2026-02-01T00:00:00.000Z')`,
      [EVENT_A, CLINIC_A, EVENT_B, CLINIC_B],
    )
  })

  afterAll(async () => {
    await db?.close()
  })

  it("enforces tenant isolation on reads and writes and forbids updates/deletes", async () => {
    await db.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_A)
      const visible = await tx.query<{ id: string }>(
        "SELECT id FROM callback_events ORDER BY id",
      )
      expect(visible.rows.map((r) => r.id)).toEqual([EVENT_A])
    })

    await expect(
      db.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.query(
          `INSERT INTO callback_events (id,clinic_id,provider,event_id,occurred_at)
           VALUES ($1,$2,'sms','evt-foreign','2026-02-01T00:00:00.000Z')`,
          [EVENT_C, CLINIC_B],
        )
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "42501")

    await expect(
      db.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.query(
          "UPDATE callback_events SET event_id='mutated' WHERE id=$1",
          [EVENT_A],
        )
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "42501")

    await expect(
      db.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.query("DELETE FROM callback_events WHERE id=$1", [EVENT_A])
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "42501")

    await verifyIsolationWithoutRls(db, "callback_events", [EVENT_A, EVENT_B])
    await verifyAllTenantTables(db)
  })

  it("deduplicates event_id per clinic and validates constraints", async () => {
    await expect(
      db.admin.query(
        `INSERT INTO callback_events (id,clinic_id,provider,event_id,occurred_at)
         VALUES ($1,$2,'chat','evt-shared','2026-02-01T00:00:00.000Z')`,
        [EVENT_C, CLINIC_A],
      ),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23505")
    await expect(
      db.admin.query(
        `INSERT INTO callback_events (id,clinic_id,provider,event_id,occurred_at)
         VALUES ($1,$2,'INVALID','evt-bad-provider','2026-02-01T00:00:00.000Z')`,
        [EVENT_C, CLINIC_A],
      ),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23514")
  })
})
