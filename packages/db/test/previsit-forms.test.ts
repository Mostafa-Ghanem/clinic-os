import { randomBytes } from "node:crypto"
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
  `018f8f0f-0000-7000-8000-${String(n).padStart(12, "0")}`
const CLINIC_A = id(1)
const CLINIC_B = id(2)
const FORM_A = id(50)
const FORM_B = id(51)

async function seed(db: TestDatabase, clinicId: string, base: number) {
  const row = {
    user: id(base + 1),
    branch: id(base + 2),
    provider: id(base + 3),
    service: id(base + 4),
    patient: id(base + 5),
    appointment: id(base + 6),
  }
  await db.admin.query("INSERT INTO clinics (id,name,slug) VALUES ($1,$2,$3)", [
    clinicId,
    `Synthetic ${base}`,
    `pv-${base}`,
  ])
  await db.admin.query("INSERT INTO users (id,name,email) VALUES ($1,$2,$3)", [
    row.user,
    "Synthetic",
    `pv-${base}@example.test`,
  ])
  await db.admin.query(
    "INSERT INTO memberships (id,clinic_id,user_id,role) VALUES ($1,$2,$3,'owner')",
    [id(base + 7), clinicId, row.user],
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
  await db.admin.query(
    `INSERT INTO appointments (id,clinic_id,patient_id,branch_id,provider_id,service_id,starts_at,ends_at,status,source,booking_code)
     VALUES ($1,$2,$3,$4,$5,$6,'2030-02-03T08:00:00Z','2030-02-03T08:30:00Z','booked','phone',$7)`,
    [
      row.appointment,
      clinicId,
      row.patient,
      row.branch,
      row.provider,
      row.service,
      `PV${String(base).padStart(10, "0")}`,
    ],
  )
  return row
}

const INSERT = `INSERT INTO previsit_forms
  (id,clinic_id,appointment_id,patient_id,token_digest,expires_at,created_by)
  VALUES ($1,$2,$3,$4,$5,'2030-02-03T08:00:00Z',$6)`

describe("pre-visit forms schema", () => {
  let db: TestDatabase
  let a: Awaited<ReturnType<typeof seed>>
  let b: Awaited<ReturnType<typeof seed>>

  beforeAll(async () => {
    db = await createTestDatabase()
    a = await seed(db, CLINIC_A, 10)
    b = await seed(db, CLINIC_B, 20)
    for (const [formId, clinicId, row] of [
      [FORM_A, CLINIC_A, a],
      [FORM_B, CLINIC_B, b],
    ] as const) {
      await db.admin.query(INSERT, [
        formId,
        clinicId,
        row.appointment,
        row.patient,
        randomBytes(32),
        row.user,
      ])
    }
  })

  afterAll(async () => {
    await db?.close()
  })

  it("enforces tenant isolation", async () => {
    await verifyTenantIsolation(db, {
      table: "previsit_forms",
      clinicA: CLINIC_A,
      clinicB: CLINIC_B,
      rowIdA: FORM_A,
      rowIdB: FORM_B,
      foreignInsert: {
        id: id(52),
        clinic_id: CLINIC_B,
        appointment_id: b.appointment,
        patient_id: b.patient,
        token_digest: randomBytes(32),
        expires_at: "2030-02-03T08:00:00Z",
        created_by: b.user,
      },
    })
    await verifyIsolationWithoutRls(db, "previsit_forms", [FORM_A, FORM_B])
    await verifyAllTenantTables(db)
  })

  it("refuses cross-clinic references and a second open form", async () => {
    await expect(
      db.admin.query(INSERT, [
        id(53),
        CLINIC_A,
        b.appointment,
        b.patient,
        randomBytes(32),
        a.user,
      ]),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23503")
    await expect(
      db.admin.query(INSERT, [
        id(54),
        CLINIC_A,
        a.appointment,
        a.patient,
        randomBytes(32),
        a.user,
      ]),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23505")
  })
})
