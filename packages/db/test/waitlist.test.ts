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

const id = (n: number) =>
  `018f9f0f-0000-7000-8000-${String(n).padStart(12, "0")}`
const CLINIC_A = id(1)
const CLINIC_B = id(2)
const ENTRY_A = id(50)
const ENTRY_B = id(51)
const OFFER_A = id(60)
const OFFER_B = id(61)

async function seed(db: TestDatabase, clinicId: string, base: number) {
  const row = {
    user: id(base + 1),
    branch: id(base + 2),
    provider: id(base + 3),
    service: id(base + 4),
    patient: id(base + 5),
  }
  await db.admin.query("INSERT INTO clinics (id,name,slug) VALUES ($1,$2,$3)", [
    clinicId,
    `Synthetic ${base}`,
    `wl-${base}`,
  ])
  await db.admin.query("INSERT INTO users (id,name,email) VALUES ($1,$2,$3)", [
    row.user,
    "Synthetic",
    `wl-${base}@example.test`,
  ])
  await db.admin.query(
    "INSERT INTO memberships (id,clinic_id,user_id,role) VALUES ($1,$2,$3,'owner')",
    [id(base + 6), clinicId, row.user],
  )
  await db.admin.query(
    "INSERT INTO branches (id,clinic_id,name) VALUES ($1,$2,'Main')",
    [row.branch, clinicId],
  )
  await db.admin.query(
    "INSERT INTO providers (id,clinic_id,user_id,display_name) VALUES ($1,$2,$3,'Dr')",
    [row.provider, clinicId, row.user],
  )
  await db.admin.query(
    "INSERT INTO services (id,clinic_id,name_ar,kind,duration_min,price_piastres) VALUES ($1,$2,'كشف','consultation',30,10000)",
    [row.service, clinicId],
  )
  await db.admin.query(
    "INSERT INTO patients (id,clinic_id,full_name,full_name_normalized,sex) VALUES ($1,$2,'Synthetic','synthetic','unknown')",
    [row.patient, clinicId],
  )
  return row
}

const INSERT_ENTRY = `INSERT INTO waitlist_entries
  (id,clinic_id,patient_id,provider_id,branch_id,service_id,date_from,date_to,created_by)
  VALUES ($1,$2,$3,$4,$5,$6,'2030-02-01','2030-02-05',$7)`

const SLOT = "2030-02-03T08:00:00Z"

const INSERT_OFFER = `INSERT INTO waitlist_offers
  (id,clinic_id,entry_id,provider_id,branch_id,starts_at,expires_at,next_send_at)
  VALUES ($1,$2,$3,$4,$5,$6,'2030-02-03T07:00:00Z',now())`

describe("waiting list schema", () => {
  let db: TestDatabase
  let a: Awaited<ReturnType<typeof seed>>
  let b: Awaited<ReturnType<typeof seed>>

  const entry = (
    entryId: string,
    clinicId: string,
    row: Awaited<ReturnType<typeof seed>>,
  ) => [
    entryId,
    clinicId,
    row.patient,
    row.provider,
    row.branch,
    row.service,
    row.user,
  ]

  beforeAll(async () => {
    db = await createTestDatabase()
    a = await seed(db, CLINIC_A, 10)
    b = await seed(db, CLINIC_B, 20)
    await db.admin.query(INSERT_ENTRY, entry(ENTRY_A, CLINIC_A, a))
    await db.admin.query(INSERT_ENTRY, entry(ENTRY_B, CLINIC_B, b))
    await db.admin.query(INSERT_OFFER, [
      OFFER_A,
      CLINIC_A,
      ENTRY_A,
      a.provider,
      a.branch,
      SLOT,
    ])
    await db.admin.query(INSERT_OFFER, [
      OFFER_B,
      CLINIC_B,
      ENTRY_B,
      b.provider,
      b.branch,
      SLOT,
    ])
  })

  afterAll(async () => {
    await db?.close()
  })

  it("isolates entries and offers by clinic", async () => {
    await verifyTenantIsolation(db, {
      table: "waitlist_entries",
      clinicA: CLINIC_A,
      clinicB: CLINIC_B,
      rowIdA: ENTRY_A,
      rowIdB: ENTRY_B,
      foreignInsert: {
        id: id(52),
        clinic_id: CLINIC_B,
        patient_id: b.patient,
        provider_id: b.provider,
        branch_id: b.branch,
        service_id: b.service,
        date_from: "2030-02-01",
        date_to: "2030-02-02",
        status: "cancelled",
        created_by: b.user,
      },
    })
    await verifyTenantIsolation(db, {
      table: "waitlist_offers",
      clinicA: CLINIC_A,
      clinicB: CLINIC_B,
      rowIdA: OFFER_A,
      rowIdB: OFFER_B,
      foreignInsert: {
        id: id(62),
        clinic_id: CLINIC_B,
        entry_id: ENTRY_B,
        provider_id: b.provider,
        branch_id: b.branch,
        starts_at: "2030-02-04T08:00:00Z",
        expires_at: "2030-02-04T07:00:00Z",
        next_send_at: "2030-02-01T00:00:00Z",
        status: "declined",
      },
    })
    await verifyIsolationWithoutRls(db, "waitlist_entries", [ENTRY_A, ENTRY_B])
    await verifyIsolationWithoutRls(db, "waitlist_offers", [OFFER_A, OFFER_B])
    await verifyAllTenantTables(db)
  })

  it("refuses cross-clinic references and two live offers", async () => {
    await expect(
      db.admin.query(INSERT_OFFER, [
        id(63),
        CLINIC_A,
        ENTRY_B,
        a.provider,
        a.branch,
        "2030-02-03T09:00:00Z",
      ]),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23503")
    await expect(
      db.admin.query(INSERT_OFFER, [
        id(64),
        CLINIC_A,
        ENTRY_A,
        a.provider,
        a.branch,
        SLOT,
      ]),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23505")
  })
})
