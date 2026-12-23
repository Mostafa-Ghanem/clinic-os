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
  `018f4f0f-0000-7000-8000-${String(n).padStart(12, "0")}`
const CLINIC_A = id(1)
const CLINIC_B = id(2)
const MATCH_A = id(50)
const MATCH_B = id(51)
const MATCH_C = id(52)

async function seedClinic(db: TestDatabase, clinicId: string, base: number) {
  const userId = id(base + 1)
  const branchId = id(base + 2)
  const providerId = id(base + 3)
  const serviceId = id(base + 4)
  const oldPatientId = id(base + 5)
  const newPatientId = id(base + 6)
  const apptId = id(base + 7)
  await db.admin.query("INSERT INTO clinics (id,name,slug) VALUES ($1,$2,$3)", [
    clinicId,
    `Synthetic ${base}`,
    `pm-rls-${base}`,
  ])
  await db.admin.query("INSERT INTO users (id,name,email) VALUES ($1,$2,$3)", [
    userId,
    `Owner ${base}`,
    `pm-${base}@example.test`,
  ])
  await db.admin.query(
    "INSERT INTO memberships (id,clinic_id,user_id,role) VALUES ($1,$2,$3,'owner')",
    [id(base + 8), clinicId, userId],
  )
  await db.admin.query(
    "INSERT INTO branches (id,clinic_id,name) VALUES ($1,$2,'Main')",
    [branchId, clinicId],
  )
  await db.admin.query(
    "INSERT INTO providers (id,clinic_id,user_id,display_name) VALUES ($1,$2,$3,'Dr')",
    [providerId, clinicId, userId],
  )
  await db.admin.query(
    "INSERT INTO services (id,clinic_id,name_ar,kind,duration_min,price_piastres) VALUES ($1,$2,'كشف','consultation',30,10000)",
    [serviceId, clinicId],
  )
  await db.admin.query(
    `INSERT INTO patients (id,clinic_id,full_name,full_name_normalized,sex,phone_e164)
     VALUES ($1,$3,'Old','old','unknown','+201012345678'),
            ($2,$3,'New','new','unknown','+201012345678')`,
    [oldPatientId, newPatientId, clinicId],
  )
  await db.admin.query(
    `INSERT INTO appointments (id,clinic_id,patient_id,branch_id,provider_id,service_id,starts_at,ends_at,status,source,booking_code)
     VALUES ($1,$2,$3,$4,$5,$6,'2026-02-03T08:00:00Z','2026-02-03T08:30:00Z','booked','online',$7)`,
    [
      apptId,
      clinicId,
      newPatientId,
      branchId,
      providerId,
      serviceId,
      `PM${String(base).padStart(10, "0")}`,
    ],
  )
  return { oldPatientId, newPatientId, apptId, userId }
}

describe("booking phone matches", () => {
  let db: TestDatabase
  let fixtureB: Awaited<ReturnType<typeof seedClinic>>

  beforeAll(async () => {
    db = await createTestDatabase()
    const fixtureA = await seedClinic(db, CLINIC_A, 10)
    fixtureB = await seedClinic(db, CLINIC_B, 20)
    await db.admin.query(
      `INSERT INTO booking_phone_matches (id,clinic_id,appointment_id,new_patient_id,matched_patient_id,status)
       VALUES ($1,$2,$3,$4,$5,'pending')`,
      [
        MATCH_A,
        CLINIC_A,
        fixtureA.apptId,
        fixtureA.newPatientId,
        fixtureA.oldPatientId,
      ],
    )
    await db.admin.query(
      `INSERT INTO booking_phone_matches (id,clinic_id,appointment_id,new_patient_id,matched_patient_id,status)
       VALUES ($1,$2,$3,$4,$5,'pending')`,
      [
        MATCH_B,
        CLINIC_B,
        fixtureB.apptId,
        fixtureB.newPatientId,
        fixtureB.oldPatientId,
      ],
    )
  })

  afterAll(async () => {
    await db?.close()
  })

  it("enforces tenant isolation on reads and writes", async () => {
    await verifyTenantIsolation(db, {
      table: "booking_phone_matches",
      clinicA: CLINIC_A,
      clinicB: CLINIC_B,
      rowIdA: MATCH_A,
      rowIdB: MATCH_B,
      foreignInsert: {
        id: MATCH_C,
        clinic_id: CLINIC_B,
        appointment_id: fixtureB.apptId,
        new_patient_id: fixtureB.newPatientId,
        matched_patient_id: fixtureB.oldPatientId,
      },
    })
    await verifyIsolationWithoutRls(db, "booking_phone_matches", [
      MATCH_A,
      MATCH_B,
    ])
    await verifyAllTenantTables(db)
  })

  it("enforces distinct patients and resolution invariants", async () => {
    await expect(
      db.admin.query(
        `INSERT INTO booking_phone_matches (id,clinic_id,appointment_id,new_patient_id,matched_patient_id,status)
         VALUES ($1,$2,$3,$4,$4,'pending')`,
        [MATCH_C, CLINIC_B, fixtureB.apptId, fixtureB.oldPatientId],
      ),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23514")
    await expect(
      db.admin.query(
        "UPDATE booking_phone_matches SET status='linked' WHERE id=$1",
        [MATCH_A],
      ),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23514")
  })
})
