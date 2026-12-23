import { eq } from "drizzle-orm"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import {
  cashboxSessions,
  charges,
  expenses,
  payments,
} from "../src/schema/billing.ts"
import { branches, clinics } from "../src/schema/locations.ts"
import { patients } from "../src/schema/patients.ts"
import { appointments } from "../src/schema/scheduling.ts"
import { services } from "../src/schema/services.ts"
import { memberships, providers, users } from "../src/schema/staff.ts"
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

const CLINIC_A = "018f0f0f-0000-7000-8000-000000000001"
const CLINIC_B = "018f0f0f-0000-7000-8000-000000000002"

const USER_A = "018f0f0f-0000-7000-8000-000000009001"
const USER_B = "018f0f0f-0000-7000-8000-000000009002"

const MEMBERSHIP_A = "018f0f0f-0000-7000-8000-000000009101"
const MEMBERSHIP_B = "018f0f0f-0000-7000-8000-000000009102"

const PROVIDER_A = "018f0f0f-0000-7000-8000-000000009201"
const PROVIDER_B = "018f0f0f-0000-7000-8000-000000009202"

const BRANCH_A1 = "018f0f0f-0000-7000-8000-000000009301"
const BRANCH_A2 = "018f0f0f-0000-7000-8000-000000009302"
const BRANCH_B = "018f0f0f-0000-7000-8000-000000009303"

const PATIENT_A1 = "018f0f0f-0000-7000-8000-000000009401"
const PATIENT_A2 = "018f0f0f-0000-7000-8000-000000009402"
const PATIENT_B = "018f0f0f-0000-7000-8000-000000009403"

const SERVICE_A = "018f0f0f-0000-7000-8000-000000009501"
const SERVICE_B = "018f0f0f-0000-7000-8000-000000009502"

const APPT_A2 = "018f0f0f-0000-7000-8000-000000009601"
const APPT_B = "018f0f0f-0000-7000-8000-000000009602"

const CHARGE_A = "018f0f0f-0000-7000-8000-000000009701"
const CHARGE_A2 = "018f0f0f-0000-7000-8000-000000009702"
const CHARGE_B = "018f0f0f-0000-7000-8000-000000009703"
const CHARGE_B2 = "018f0f0f-0000-7000-8000-000000009704"
const CHARGE_TEMP = "018f0f0f-0000-7000-8000-000000009705"

const BOX_A = "018f0f0f-0000-7000-8000-000000009801"
const BOX_A2 = "018f0f0f-0000-7000-8000-000000009802"
const BOX_B = "018f0f0f-0000-7000-8000-000000009803"
const BOX_B2 = "018f0f0f-0000-7000-8000-000000009804"
const BOX_TEMP = "018f0f0f-0000-7000-8000-000000009805"

const PAYMENT_A = "018f0f0f-0000-7000-8000-000000009901"
const PAYMENT_B = "018f0f0f-0000-7000-8000-000000009902"
const PAYMENT_B2 = "018f0f0f-0000-7000-8000-000000009903"
const PAYMENT_CALLBACK = "018f0f0f-0000-7000-8000-000000009904"
const PAYMENT_TEMP = "018f0f0f-0000-7000-8000-000000009905"

const EXPENSE_A = "018f0f0f-0000-7000-8000-000000009a01"
const EXPENSE_B = "018f0f0f-0000-7000-8000-000000009a02"
const EXPENSE_B2 = "018f0f0f-0000-7000-8000-000000009a03"
const EXPENSE_TEMP = "018f0f0f-0000-7000-8000-000000009a04"

const REQ_CHARGE_A = "018f0f0f-0000-7000-8000-000000009b01"
const REQ_CHARGE_B = "018f0f0f-0000-7000-8000-000000009b02"
const REQ_PAY_A = "018f0f0f-0000-7000-8000-000000009b03"
const REQ_PAY_B = "018f0f0f-0000-7000-8000-000000009b04"
const REQ_EXP_A = "018f0f0f-0000-7000-8000-000000009b05"
const REQ_EXP_B = "018f0f0f-0000-7000-8000-000000009b06"
const REQ_EXTRA_1 = "018f0f0f-0000-7000-8000-000000009b07"
const REQ_EXTRA_2 = "018f0f0f-0000-7000-8000-000000009b08"

const email = (local: string) =>
  `${local}${String.fromCharCode(64)}example.test`

const T0900 = "2026-12-23T09:00:00.000Z"
const T0930 = "2026-12-23T09:30:00.000Z"
const T1000 = "2026-12-23T10:00:00.000Z"
const T1030 = "2026-12-23T10:30:00.000Z"
const T1200 = "2026-12-23T12:00:00.000Z"

describe("charges, cashbox_sessions, payments, and expenses schema and isolation", () => {
  let testDb: TestDatabase

  beforeAll(async () => {
    testDb = await createTestDatabase()

    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      await tx.orm.insert(users).values([
        { id: USER_A, name: "أمين صندوق أ", email: email("bill-a") },
        { id: USER_B, name: "أمين صندوق ب", email: email("bill-b") },
      ])
    })

    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_A)

      await tx.orm.insert(clinics).values({
        id: CLINIC_A,
        name: "عيادة تجريبية أ",
        slug: "demo-a",
      })
      await tx.orm.insert(branches).values([
        { id: BRANCH_A1, clinicId: CLINIC_A, name: "الفرع الأول" },
        { id: BRANCH_A2, clinicId: CLINIC_A, name: "الفرع الثاني" },
      ])
      await tx.orm.insert(memberships).values({
        id: MEMBERSHIP_A,
        clinicId: CLINIC_A,
        userId: USER_A,
        role: "accountant",
      })
      await tx.orm.insert(providers).values({
        id: PROVIDER_A,
        clinicId: CLINIC_A,
        userId: USER_A,
        displayName: "د. أ",
      })
      await tx.orm.insert(patients).values([
        {
          id: PATIENT_A1,
          clinicId: CLINIC_A,
          fullName: "مريض أ١",
          fullNameNormalized: "مريض ا1",
          sex: "unknown",
        },
        {
          id: PATIENT_A2,
          clinicId: CLINIC_A,
          fullName: "مريض أ٢",
          fullNameNormalized: "مريض ا2",
          sex: "female",
        },
      ])
      await tx.orm.insert(services).values({
        id: SERVICE_A,
        clinicId: CLINIC_A,
        nameAr: "كشف",
        kind: "consultation",
        durationMin: 30,
        pricePiastres: 25000,
      })
      await tx.orm.insert(appointments).values({
        id: APPT_A2,
        clinicId: CLINIC_A,
        patientId: PATIENT_A2,
        providerId: PROVIDER_A,
        serviceId: SERVICE_A,
        branchId: BRANCH_A1,
        startsAt: T1000,
        endsAt: T1030,
        status: "booked",
        source: "phone",
        bookingCode: "BILLCODE0001",
      })
      await tx.orm.insert(charges).values([
        {
          id: CHARGE_A,
          clinicId: CLINIC_A,
          patientId: PATIENT_A1,
          serviceId: SERVICE_A,
          amountPiastres: 25000,
          discountPiastres: 0,
          createdBy: USER_A,
          requestKey: REQ_CHARGE_A,
        },
        {
          id: CHARGE_A2,
          clinicId: CLINIC_A,
          patientId: PATIENT_A2,
          appointmentId: APPT_A2,
          serviceId: SERVICE_A,
          amountPiastres: 25000,
          discountPiastres: 0,
          createdBy: USER_A,
          requestKey: REQ_EXTRA_1,
        },
      ])
      await tx.orm.insert(cashboxSessions).values({
        id: BOX_A,
        clinicId: CLINIC_A,
        branchId: BRANCH_A1,
        userId: USER_A,
        openedAt: T0900,
        openingPiastres: 10000,
      })
      await tx.orm.insert(payments).values({
        id: PAYMENT_A,
        clinicId: CLINIC_A,
        patientId: PATIENT_A1,
        branchId: BRANCH_A1,
        chargeId: CHARGE_A,
        cashboxSessionId: BOX_A,
        amountPiastres: 25000,
        method: "cash",
        receivedBy: USER_A,
        receiptNo: "RCP-0001",
        requestKey: REQ_PAY_A,
      })
      await tx.orm.insert(expenses).values({
        id: EXPENSE_A,
        clinicId: CLINIC_A,
        cashboxSessionId: BOX_A,
        category: "supplies",
        amountPiastres: 2000,
        createdBy: USER_A,
        requestKey: REQ_EXP_A,
      })
    })

    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_B)

      await tx.orm.insert(clinics).values({
        id: CLINIC_B,
        name: "عيادة تجريبية ب",
        slug: "demo-b",
      })
      await tx.orm.insert(branches).values({
        id: BRANCH_B,
        clinicId: CLINIC_B,
        name: "الفرع الرئيسي",
      })
      await tx.orm.insert(memberships).values({
        id: MEMBERSHIP_B,
        clinicId: CLINIC_B,
        userId: USER_B,
        role: "accountant",
      })
      await tx.orm.insert(providers).values({
        id: PROVIDER_B,
        clinicId: CLINIC_B,
        userId: USER_B,
        displayName: "د. ب",
      })
      await tx.orm.insert(patients).values({
        id: PATIENT_B,
        clinicId: CLINIC_B,
        fullName: "مريض ب",
        fullNameNormalized: "مريض ب",
        sex: "unknown",
      })
      await tx.orm.insert(services).values({
        id: SERVICE_B,
        clinicId: CLINIC_B,
        nameAr: "كشف",
        kind: "consultation",
        durationMin: 30,
        pricePiastres: 25000,
      })
      await tx.orm.insert(appointments).values({
        id: APPT_B,
        clinicId: CLINIC_B,
        patientId: PATIENT_B,
        providerId: PROVIDER_B,
        serviceId: SERVICE_B,
        branchId: BRANCH_B,
        startsAt: T1000,
        endsAt: T1030,
        status: "booked",
        source: "phone",
        bookingCode: "BILLCODE0001",
      })
      await tx.orm.insert(charges).values({
        id: CHARGE_B,
        clinicId: CLINIC_B,
        patientId: PATIENT_B,
        appointmentId: APPT_B,
        serviceId: SERVICE_B,
        amountPiastres: 25000,
        discountPiastres: 0,
        createdBy: USER_B,
        requestKey: REQ_CHARGE_B,
      })
      await tx.orm.insert(cashboxSessions).values({
        id: BOX_B,
        clinicId: CLINIC_B,
        branchId: BRANCH_B,
        userId: USER_B,
        openedAt: T0900,
        openingPiastres: 10000,
      })
      await tx.orm.insert(payments).values({
        id: PAYMENT_B,
        clinicId: CLINIC_B,
        patientId: PATIENT_B,
        branchId: BRANCH_B,
        chargeId: CHARGE_B,
        cashboxSessionId: BOX_B,
        amountPiastres: 25000,
        method: "cash",
        receivedBy: USER_B,
        receiptNo: "RCP-0001",
        requestKey: REQ_PAY_B,
      })
      await tx.orm.insert(expenses).values({
        id: EXPENSE_B,
        clinicId: CLINIC_B,
        cashboxSessionId: BOX_B,
        category: "supplies",
        amountPiastres: 2000,
        createdBy: USER_B,
        requestKey: REQ_EXP_B,
      })
    })
  })

  afterAll(async () => {
    await testDb?.close()
  })

  it("audits all tenant tables including charges, cashbox_sessions, payments, and expenses", async () => {
    await verifyAllTenantTables(testDb)
  })

  it("passes the M1 tenant isolation matrix on charges, cashbox_sessions, payments, and expenses", async () => {
    await testDb.admin.query("DELETE FROM public.charges WHERE id = $1", [
      CHARGE_A2,
    ])
    try {
      await verifyTenantIsolation(testDb, {
        table: "charges",
        clinicA: CLINIC_A,
        clinicB: CLINIC_B,
        rowIdA: CHARGE_A,
        rowIdB: CHARGE_B,
        appendOnly: true,
        updateColumn: "amount_piastres",
        foreignInsert: {
          id: CHARGE_B2,
          clinic_id: CLINIC_B,
          patient_id: PATIENT_B,
          service_id: SERVICE_B,
          amount_piastres: 10000,
          created_by: USER_B,
          request_key: REQ_EXTRA_2,
        },
      })
    } finally {
      await testDb.admin.query(
        `INSERT INTO public.charges
           (id, clinic_id, patient_id, appointment_id, service_id, amount_piastres, discount_piastres, created_by, request_key)
         VALUES ($1, $2, $3, $4, $5, 25000, 0, $6, $7)`,
        [
          CHARGE_A2,
          CLINIC_A,
          PATIENT_A2,
          APPT_A2,
          SERVICE_A,
          USER_A,
          REQ_EXTRA_1,
        ],
      )
    }

    await verifyTenantIsolation(testDb, {
      table: "cashbox_sessions",
      clinicA: CLINIC_A,
      clinicB: CLINIC_B,
      rowIdA: BOX_A,
      rowIdB: BOX_B,
      updateColumn: "opening_piastres",
      foreignInsert: {
        id: BOX_B2,
        clinic_id: CLINIC_B,
        branch_id: BRANCH_B,
        user_id: USER_B,
        opened_at: T0930,
        closed_at: T1000,
        opening_piastres: 0,
        expected_piastres: 0,
        counted_piastres: 0,
        closed_by: USER_B,
      },
    })

    await verifyTenantIsolation(testDb, {
      table: "payments",
      clinicA: CLINIC_A,
      clinicB: CLINIC_B,
      rowIdA: PAYMENT_A,
      rowIdB: PAYMENT_B,
      appendOnly: true,
      updateColumn: "amount_piastres",
      foreignInsert: {
        id: PAYMENT_B2,
        clinic_id: CLINIC_B,
        patient_id: PATIENT_B,
        branch_id: BRANCH_B,
        amount_piastres: 10000,
        method: "card",
        received_by: USER_B,
        receipt_no: "RCP-0099",
        request_key: REQ_EXTRA_2,
      },
    })

    await verifyTenantIsolation(testDb, {
      table: "expenses",
      clinicA: CLINIC_A,
      clinicB: CLINIC_B,
      rowIdA: EXPENSE_A,
      rowIdB: EXPENSE_B,
      appendOnly: true,
      updateColumn: "amount_piastres",
      foreignInsert: {
        id: EXPENSE_B2,
        clinic_id: CLINIC_B,
        cashbox_session_id: BOX_B,
        category: "supplies",
        amount_piastres: 1000,
        created_by: USER_B,
        request_key: REQ_EXTRA_2,
      },
    })
  })

  it("exposes cross-tenant payments in disposable negative control without RLS", async () => {
    await verifyIsolationWithoutRls(testDb, "payments", [PAYMENT_A, PAYMENT_B])
  })

  it("rejects cross-patient appointment/charge and clinic B actor/cashbox/parent references with 23503", async () => {
    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(charges).values({
          id: CHARGE_TEMP,
          clinicId: CLINIC_A,
          patientId: PATIENT_A1,
          appointmentId: APPT_A2,
          serviceId: SERVICE_A,
          amountPiastres: 10000,
          createdBy: USER_A,
          requestKey: REQ_EXTRA_2,
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23503")

    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(charges).values({
          id: CHARGE_TEMP,
          clinicId: CLINIC_A,
          patientId: PATIENT_A1,
          serviceId: SERVICE_B,
          amountPiastres: 10000,
          createdBy: USER_A,
          requestKey: REQ_EXTRA_2,
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23503")

    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(payments).values({
          id: PAYMENT_TEMP,
          clinicId: CLINIC_A,
          patientId: PATIENT_A1,
          branchId: BRANCH_A1,
          chargeId: CHARGE_A2,
          amountPiastres: 1000,
          method: "card",
          receivedBy: USER_A,
          receiptNo: "RCP-CROSS-CHARGE",
          requestKey: REQ_EXTRA_2,
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23503")

    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(payments).values({
          id: PAYMENT_TEMP,
          clinicId: CLINIC_A,
          patientId: PATIENT_A1,
          branchId: BRANCH_A1,
          cashboxSessionId: BOX_B,
          amountPiastres: 1000,
          method: "cash",
          receivedBy: USER_A,
          receiptNo: "RCP-CROSS-BOX",
          requestKey: REQ_EXTRA_2,
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23503")

    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(expenses).values({
          id: EXPENSE_TEMP,
          clinicId: CLINIC_A,
          cashboxSessionId: BOX_A,
          category: "supplies",
          amountPiastres: 1000,
          createdBy: USER_B,
          requestKey: REQ_EXTRA_2,
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23503")
  })

  it("rejects cash payment on a different branch than its cashbox (23503) and payment missing branch_id (23502)", async () => {
    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(payments).values({
          id: PAYMENT_TEMP,
          clinicId: CLINIC_A,
          patientId: PATIENT_A1,
          branchId: BRANCH_A2,
          cashboxSessionId: BOX_A,
          amountPiastres: 1000,
          method: "cash",
          receivedBy: USER_A,
          receiptNo: "RCP-WRONG-BRANCH",
          requestKey: REQ_EXTRA_2,
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23503")

    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.query(
          `INSERT INTO public.payments
             (id, clinic_id, patient_id, branch_id, amount_piastres, method, received_by, receipt_no, request_key)
           VALUES ($1, $2, $3, NULL, 1000, 'card', $4, 'RCP-NO-BRANCH', $5)`,
          [PAYMENT_TEMP, CLINIC_A, PATIENT_A1, USER_A, REQ_EXTRA_2],
        )
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23502")
  })

  it("rejects negative payment, zero expense, discount > amount, cash/noncash box mismatches, and incomplete closed cashbox with 23514", async () => {
    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(payments).values({
          id: PAYMENT_TEMP,
          clinicId: CLINIC_A,
          patientId: PATIENT_A1,
          branchId: BRANCH_A1,
          amountPiastres: -1,
          method: "card",
          receivedBy: USER_A,
          receiptNo: "RCP-NEG",
          requestKey: REQ_EXTRA_2,
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23514")

    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(expenses).values({
          id: EXPENSE_TEMP,
          clinicId: CLINIC_A,
          cashboxSessionId: BOX_A,
          category: "supplies",
          amountPiastres: 0,
          createdBy: USER_A,
          requestKey: REQ_EXTRA_2,
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23514")

    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(charges).values({
          id: CHARGE_TEMP,
          clinicId: CLINIC_A,
          patientId: PATIENT_A1,
          serviceId: SERVICE_A,
          amountPiastres: 10000,
          discountPiastres: 10001,
          createdBy: USER_A,
          requestKey: REQ_EXTRA_2,
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23514")

    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(payments).values({
          id: PAYMENT_TEMP,
          clinicId: CLINIC_A,
          patientId: PATIENT_A1,
          branchId: BRANCH_A1,
          cashboxSessionId: null,
          amountPiastres: 1000,
          method: "cash",
          receivedBy: USER_A,
          receiptNo: "RCP-CASH-NOBOX",
          requestKey: REQ_EXTRA_2,
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23514")

    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(payments).values({
          id: PAYMENT_TEMP,
          clinicId: CLINIC_A,
          patientId: PATIENT_A1,
          branchId: BRANCH_A1,
          cashboxSessionId: BOX_A,
          amountPiastres: 1000,
          method: "cash",
          receivedBy: null,
          receiptNo: "RCP-CASH-NOACTOR",
          requestKey: null,
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23514")

    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(payments).values({
          id: PAYMENT_TEMP,
          clinicId: CLINIC_A,
          patientId: PATIENT_A1,
          branchId: BRANCH_A1,
          cashboxSessionId: BOX_A,
          amountPiastres: 1000,
          method: "card",
          receivedBy: USER_A,
          receiptNo: "RCP-CARD-WITHBOX",
          requestKey: REQ_EXTRA_2,
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23514")

    for (const badClose of [
      { expectedPiastres: null, countedPiastres: 33000, closedBy: USER_A },
      { expectedPiastres: 33000, countedPiastres: null, closedBy: USER_A },
      { expectedPiastres: 33000, countedPiastres: 33000, closedBy: null },
    ]) {
      await expect(
        testDb.database.transaction(async (tx) => {
          await tx.setRole("clinic_app")
          await tx.setLocal("app.clinic_id", CLINIC_A)
          await tx.orm.insert(cashboxSessions).values({
            id: BOX_TEMP,
            clinicId: CLINIC_A,
            branchId: BRANCH_A2,
            userId: USER_A,
            openedAt: T0900,
            closedAt: T1200,
            ...badClose,
          })
        }),
      ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23514")
    }
  })

  it("allows only one open cashbox_session per branch and user (23505) and allows a new session after close", async () => {
    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(cashboxSessions).values({
          id: BOX_TEMP,
          clinicId: CLINIC_A,
          branchId: BRANCH_A1,
          userId: USER_A,
          openedAt: T1000,
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23505")

    try {
      await testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)

        await tx.orm.insert(cashboxSessions).values({
          id: BOX_TEMP,
          clinicId: CLINIC_A,
          branchId: BRANCH_A2,
          userId: USER_A,
          openedAt: T0900,
        })
        await tx.orm
          .update(cashboxSessions)
          .set({
            closedAt: T1000,
            expectedPiastres: 0,
            countedPiastres: 0,
            closedBy: USER_A,
            updatedAt: T1000,
          })
          .where(eq(cashboxSessions.id, BOX_TEMP))

        await tx.orm.insert(cashboxSessions).values({
          id: BOX_A2,
          clinicId: CLINIC_A,
          branchId: BRANCH_A2,
          userId: USER_A,
          openedAt: T1030,
        })
      })
    } finally {
      await testDb.admin.query(
        "DELETE FROM public.cashbox_sessions WHERE id = ANY($1::uuid[])",
        [[BOX_TEMP, BOX_A2]],
      )
    }
  })

  it("enforces unique receipt_no and actor request_key across charges, payments, and expenses (23505)", async () => {
    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(charges).values({
          id: CHARGE_TEMP,
          clinicId: CLINIC_A,
          patientId: PATIENT_A1,
          serviceId: SERVICE_A,
          amountPiastres: 25000,
          createdBy: USER_A,
          requestKey: REQ_CHARGE_A,
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23505")

    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(payments).values({
          id: PAYMENT_TEMP,
          clinicId: CLINIC_A,
          patientId: PATIENT_A1,
          branchId: BRANCH_A1,
          amountPiastres: 5000,
          method: "card",
          receivedBy: USER_A,
          receiptNo: "RCP-0001",
          requestKey: REQ_EXTRA_2,
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23505")

    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(payments).values({
          id: PAYMENT_TEMP,
          clinicId: CLINIC_A,
          patientId: PATIENT_A1,
          branchId: BRANCH_A1,
          amountPiastres: 5000,
          method: "card",
          receivedBy: USER_A,
          receiptNo: "RCP-UNIQUE-NEW",
          requestKey: REQ_PAY_A,
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23505")

    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(expenses).values({
          id: EXPENSE_TEMP,
          clinicId: CLINIC_A,
          cashboxSessionId: BOX_A,
          category: "supplies",
          amountPiastres: 500,
          createdBy: USER_A,
          requestKey: REQ_EXP_A,
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23505")
  })

  it("permits null request_key on noncash callback payment with null actor and rejects null request_key on charges/expenses with 23502", async () => {
    try {
      await testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        const callbackPay = await tx.orm
          .insert(payments)
          .values({
            id: PAYMENT_CALLBACK,
            clinicId: CLINIC_A,
            patientId: PATIENT_A1,
            branchId: BRANCH_A1,
            amountPiastres: 15000,
            method: "instapay",
            receivedBy: null,
            receiptNo: "RCP-CALLBACK-1",
            requestKey: null,
          })
          .returning()

        expect(callbackPay[0]?.requestKey).toBeNull()
        expect(callbackPay[0]?.receivedBy).toBeNull()
      })
    } finally {
      await testDb.admin.query("DELETE FROM public.payments WHERE id = $1", [
        PAYMENT_CALLBACK,
      ])
    }

    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.query(
          `INSERT INTO public.charges
             (id, clinic_id, patient_id, service_id, amount_piastres, created_by, request_key)
           VALUES ($1, $2, $3, $4, 10000, $5, NULL)`,
          [CHARGE_TEMP, CLINIC_A, PATIENT_A1, SERVICE_A, USER_A],
        )
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23502")

    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.query(
          `INSERT INTO public.expenses
             (id, clinic_id, cashbox_session_id, category, amount_piastres, created_by, request_key)
           VALUES ($1, $2, $3, 'supplies', 500, $4, NULL)`,
          [EXPENSE_TEMP, CLINIC_A, BOX_A, USER_A],
        )
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23502")
  })

  it("preserves charge amount_piastres snapshot after admin changes service price_piastres", async () => {
    await testDb.admin.query(
      "UPDATE public.services SET price_piastres = 40000 WHERE id = $1",
      [SERVICE_A],
    )
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_A)
      const row = await tx.orm
        .select({ amountPiastres: charges.amountPiastres })
        .from(charges)
        .where(eq(charges.id, CHARGE_A))
      expect(row[0]?.amountPiastres).toBe(25000)
    })
  })
})
