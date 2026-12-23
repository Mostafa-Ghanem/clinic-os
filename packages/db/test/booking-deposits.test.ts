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

const id = (value: number) =>
  `018f0f0f-0000-7000-8000-${String(value).padStart(12, "0")}`
const A = id(1)
const B = id(2)
const APPOINTMENT_A = id(1007)
const PAYMENT_A = id(1008)
const APPOINTMENT_B = id(2007)
const PAYMENT_B = id(2008)
const APPOINTMENT_A2 = id(3007)
const DEPOSIT_A = id(101)
const DEPOSIT_B = id(102)

type DepositStatus = "pending" | "paid" | "failed" | "cancelled"

interface DepositValues {
  id: string
  appointmentId: string
  idempotencyKey: string
  clinicId?: string
  paymentId?: string | null
  providerReference?: string | null
  amountPiastres?: number
  status?: DepositStatus
  processedAt?: string | null
}

async function seedAppointment(
  db: TestDatabase,
  clinicId: string,
  offset: number,
): Promise<void> {
  const userId = id(offset + 1)
  const membershipId = id(offset + 2)
  const providerId = id(offset + 3)
  const branchId = id(offset + 4)
  const patientId = id(offset + 5)
  const serviceId = id(offset + 6)
  const appointmentId = id(offset + 7)
  const paymentId = id(offset + 8)

  await db.admin.query(
    "INSERT INTO users (id,name,email) VALUES ($1,'Synthetic User',$2)",
    [userId, `synthetic${offset}@example.test`],
  )
  await db.admin.query(
    "INSERT INTO memberships (id,clinic_id,user_id,role) VALUES ($1,$2,$3,'owner')",
    [membershipId, clinicId, userId],
  )
  await db.admin.query(
    "INSERT INTO providers (id,clinic_id,user_id,display_name) VALUES ($1,$2,$3,'Synthetic Provider')",
    [providerId, clinicId, userId],
  )
  await db.admin.query(
    "INSERT INTO branches (id,clinic_id,name) VALUES ($1,$2,$3)",
    [branchId, clinicId, `Synthetic Branch ${offset}`],
  )
  await db.admin.query(
    "INSERT INTO patients (id,clinic_id,full_name,full_name_normalized,sex) VALUES ($1,$2,'Synthetic Patient','synthetic patient','unknown')",
    [patientId, clinicId],
  )
  await db.admin.query(
    "INSERT INTO services (id,clinic_id,name_ar,kind,duration_min,price_piastres) VALUES ($1,$2,$3,'consultation',30,0)",
    [serviceId, clinicId, `خدمة تجريبية ${offset}`],
  )
  await db.admin.query(
    "INSERT INTO appointments (id,clinic_id,patient_id,provider_id,service_id,branch_id,starts_at,ends_at,status,source,booking_code) VALUES ($1,$2,$3,$4,$5,$6,'2030-01-01T10:00:00Z','2030-01-01T10:30:00Z','confirmed','online',$7)",
    [
      appointmentId,
      clinicId,
      patientId,
      providerId,
      serviceId,
      branchId,
      String(offset).padStart(12, "0"),
    ],
  )
  await db.admin.query(
    "INSERT INTO payments (id,clinic_id,patient_id,branch_id,amount_piastres,method,receipt_no) VALUES ($1,$2,$3,$4,500,'card',$5)",
    [paymentId, clinicId, patientId, branchId, `R${offset}`],
  )
}

async function insertDeposit(
  db: TestDatabase,
  values: DepositValues,
): Promise<void> {
  await db.admin.query(
    "INSERT INTO booking_deposits (id,clinic_id,appointment_id,payment_id,provider,provider_reference,idempotency_key,amount_piastres,status,processed_at) VALUES ($1,$2,$3,$4,'fake',$5,$6,$7,$8,$9)",
    [
      values.id,
      values.clinicId ?? A,
      values.appointmentId,
      values.paymentId ?? null,
      values.providerReference ?? null,
      values.idempotencyKey,
      values.amountPiastres ?? 100,
      values.status ?? "pending",
      values.processedAt ?? null,
    ],
  )
}

async function expectSqlState(
  operation: Promise<unknown>,
  expected: string,
): Promise<void> {
  await expect(operation).rejects.toSatisfy(
    (error: unknown) => getSqlState(error) === expected,
  )
}

describe("booking deposits", () => {
  let db: TestDatabase

  beforeAll(async () => {
    db = await createTestDatabase()
    await db.admin.query(
      "INSERT INTO clinics (id,name,slug) VALUES ($1,'Synthetic A','synthetic-a'),($2,'Synthetic B','synthetic-b')",
      [A, B],
    )
    await seedAppointment(db, A, 1000)
    await seedAppointment(db, B, 2000)
    await seedAppointment(db, A, 3000)
    await insertDeposit(db, {
      id: DEPOSIT_A,
      appointmentId: APPOINTMENT_A,
      idempotencyKey: "seed",
      status: "failed",
    })
    await insertDeposit(db, {
      id: DEPOSIT_B,
      clinicId: B,
      appointmentId: APPOINTMENT_B,
      idempotencyKey: "seed",
      providerReference: "fake-reference",
      status: "failed",
    })
  })

  afterAll(async () => {
    await db?.close()
  })

  it("keeps deposits disabled and enforces the tenant isolation matrix", async () => {
    const settings = await db.admin.query<{ deposit_piastres: number }>(
      "SELECT deposit_piastres FROM clinics WHERE id IN ($1,$2) ORDER BY id",
      [A, B],
    )
    expect(settings.rows.map((row) => row.deposit_piastres)).toEqual([0, 0])

    await verifyTenantIsolation(db, {
      table: "booking_deposits",
      clinicA: A,
      clinicB: B,
      rowIdA: DEPOSIT_A,
      rowIdB: DEPOSIT_B,
      foreignInsert: {
        id: id(103),
        clinic_id: B,
        appointment_id: APPOINTMENT_B,
        provider: "fake",
        idempotency_key: "foreign-attempt",
        amount_piastres: 100,
        status: "failed",
      },
    })
    await verifyIsolationWithoutRls(db, "booking_deposits", [
      DEPOSIT_A,
      DEPOSIT_B,
    ])
    await verifyAllTenantTables(db)
  })

  it("checks synthetic payment references, deposit states, and retries", async () => {
    const reject = (values: DepositValues, state: string) =>
      expectSqlState(insertDeposit(db, values), state)

    await reject(
      {
        id: id(201),
        appointmentId: APPOINTMENT_A,
        idempotencyKey: "zero-amount",
        amountPiastres: 0,
      },
      "23514",
    )
    await reject(
      {
        id: id(202),
        appointmentId: APPOINTMENT_A,
        idempotencyKey: "negative-amount",
        amountPiastres: -1,
      },
      "23514",
    )
    await reject(
      {
        id: id(203),
        appointmentId: APPOINTMENT_A,
        idempotencyKey: "paid-without-payment",
        status: "paid",
      },
      "23514",
    )
    await reject(
      {
        id: id(204),
        appointmentId: APPOINTMENT_A,
        idempotencyKey: "paid-without-time",
        paymentId: PAYMENT_A,
        status: "paid",
      },
      "23514",
    )
    await reject(
      {
        id: id(205),
        appointmentId: APPOINTMENT_A,
        idempotencyKey: "pending-with-payment",
        paymentId: PAYMENT_A,
        processedAt: "2030-01-01T00:00:00Z",
      },
      "23514",
    )

    await reject(
      {
        id: id(206),
        appointmentId: APPOINTMENT_B,
        idempotencyKey: "wrong-appointment-tenant",
        status: "failed",
      },
      "23503",
    )
    await reject(
      {
        id: id(207),
        appointmentId: APPOINTMENT_A2,
        idempotencyKey: "wrong-payment-tenant",
        paymentId: PAYMENT_B,
        status: "paid",
        processedAt: "2030-01-01T00:00:00Z",
      },
      "23503",
    )

    const retryId = id(220)
    await insertDeposit(db, {
      id: retryId,
      appointmentId: APPOINTMENT_A,
      idempotencyKey: "retry-after-failure",
      providerReference: "fake-reference",
    })
    await reject(
      {
        id: id(221),
        appointmentId: APPOINTMENT_A,
        idempotencyKey: "duplicate-pending",
      },
      "23505",
    )

    await db.admin.query(
      "UPDATE booking_deposits SET status='paid',payment_id=$1,processed_at='2030-01-01T00:00:00Z' WHERE id=$2",
      [PAYMENT_A, retryId],
    )
    await reject(
      {
        id: id(222),
        appointmentId: APPOINTMENT_A,
        idempotencyKey: "pending-after-paid",
      },
      "23505",
    )
    await reject(
      {
        id: id(223),
        appointmentId: APPOINTMENT_A2,
        idempotencyKey: "duplicate-payment",
        paymentId: PAYMENT_A,
        status: "paid",
        processedAt: "2030-01-01T00:00:00Z",
      },
      "23505",
    )
    await reject(
      {
        id: id(224),
        appointmentId: APPOINTMENT_A2,
        idempotencyKey: "duplicate-reference",
        providerReference: "fake-reference",
        status: "failed",
      },
      "23505",
    )
    await reject(
      {
        id: id(225),
        appointmentId: APPOINTMENT_A2,
        idempotencyKey: "retry-after-failure",
        status: "failed",
      },
      "23505",
    )

    await db.admin.query(
      "UPDATE booking_deposits SET deleted_at=now() WHERE id=$1",
      [retryId],
    )
    await insertDeposit(db, {
      id: id(226),
      appointmentId: APPOINTMENT_A,
      idempotencyKey: "retry-after-deletion",
    })
  })
})
