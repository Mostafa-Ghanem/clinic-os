import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { cashboxSessions, charges, payments } from "../src/schema/billing.ts"
import { chargeVoids, paymentRefunds } from "../src/schema/billing-reversals.ts"
import { branches, clinics } from "../src/schema/locations.ts"
import { patients } from "../src/schema/patients.ts"
import { services } from "../src/schema/services.ts"
import { memberships, users } from "../src/schema/staff.ts"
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

const USER_A = "018f0f0f-0000-7000-8000-00000000a001"
const USER_B = "018f0f0f-0000-7000-8000-00000000a002"

const MEMBERSHIP_A = "018f0f0f-0000-7000-8000-00000000a101"
const MEMBERSHIP_B = "018f0f0f-0000-7000-8000-00000000a102"

const BRANCH_A = "018f0f0f-0000-7000-8000-00000000a201"
const BRANCH_B = "018f0f0f-0000-7000-8000-00000000a202"

const PATIENT_A1 = "018f0f0f-0000-7000-8000-00000000a301"
const PATIENT_A2 = "018f0f0f-0000-7000-8000-00000000a302"
const PATIENT_B = "018f0f0f-0000-7000-8000-00000000a303"

const SERVICE_A = "018f0f0f-0000-7000-8000-00000000a401"
const SERVICE_B = "018f0f0f-0000-7000-8000-00000000a402"

const BOX_A = "018f0f0f-0000-7000-8000-00000000a501"
const BOX_B = "018f0f0f-0000-7000-8000-00000000a502"

const CHARGE_A = "018f0f0f-0000-7000-8000-00000000a601"
const CHARGE_A2 = "018f0f0f-0000-7000-8000-00000000a602"
const CHARGE_B = "018f0f0f-0000-7000-8000-00000000a603"

const PAYMENT_A = "018f0f0f-0000-7000-8000-00000000a701"
const PAYMENT_A2 = "018f0f0f-0000-7000-8000-00000000a702"
const PAYMENT_B = "018f0f0f-0000-7000-8000-00000000a703"

const REFUND_A = "018f0f0f-0000-7000-8000-00000000a801"
const REFUND_B = "018f0f0f-0000-7000-8000-00000000a802"
const REFUND_B2 = "018f0f0f-0000-7000-8000-00000000a803"
const REFUND_TEMP = "018f0f0f-0000-7000-8000-00000000a804"

const VOID_A = "018f0f0f-0000-7000-8000-00000000a901"
const VOID_B = "018f0f0f-0000-7000-8000-00000000a902"
const VOID_B2 = "018f0f0f-0000-7000-8000-00000000a903"
const VOID_ZERO = "018f0f0f-0000-7000-8000-00000000a904"
const VOID_TEMP = "018f0f0f-0000-7000-8000-00000000a905"

const REQ_1 = "018f0f0f-0000-7000-8000-00000000aa01"
const REQ_2 = "018f0f0f-0000-7000-8000-00000000aa02"
const REQ_3 = "018f0f0f-0000-7000-8000-00000000aa03"
const REQ_4 = "018f0f0f-0000-7000-8000-00000000aa04"
const REQ_5 = "018f0f0f-0000-7000-8000-00000000aa05"
const REQ_6 = "018f0f0f-0000-7000-8000-00000000aa06"
const REQ_7 = "018f0f0f-0000-7000-8000-00000000aa07"
const REQ_8 = "018f0f0f-0000-7000-8000-00000000aa08"
const REQ_9 = "018f0f0f-0000-7000-8000-00000000aa09"
const REQ_10 = "018f0f0f-0000-7000-8000-00000000aa10"

const email = (local: string) =>
  `${local}${String.fromCharCode(64)}example.test`

const T0900 = "2026-12-23T09:00:00.000Z"

describe("payment_refunds and charge_voids schema, constraints, and tenant isolation", () => {
  let testDb: TestDatabase

  beforeAll(async () => {
    testDb = await createTestDatabase()

    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      await tx.orm.insert(users).values([
        { id: USER_A, name: "محاسب أ", email: email("rev-a") },
        { id: USER_B, name: "محاسب ب", email: email("rev-b") },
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
      await tx.orm.insert(branches).values({
        id: BRANCH_A,
        clinicId: CLINIC_A,
        name: "الفرع الأول",
      })
      await tx.orm.insert(memberships).values({
        id: MEMBERSHIP_A,
        clinicId: CLINIC_A,
        userId: USER_A,
        role: "accountant",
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
        pricePiastres: 20000,
      })
      await tx.orm.insert(cashboxSessions).values({
        id: BOX_A,
        clinicId: CLINIC_A,
        branchId: BRANCH_A,
        userId: USER_A,
        openedAt: T0900,
      })
      await tx.orm.insert(charges).values([
        {
          id: CHARGE_A,
          clinicId: CLINIC_A,
          patientId: PATIENT_A1,
          serviceId: SERVICE_A,
          amountPiastres: 20000,
          createdBy: USER_A,
          requestKey: REQ_1,
        },
        {
          id: CHARGE_A2,
          clinicId: CLINIC_A,
          patientId: PATIENT_A2,
          serviceId: SERVICE_A,
          amountPiastres: 0,
          createdBy: USER_A,
          requestKey: REQ_2,
        },
      ])
      await tx.orm.insert(payments).values([
        {
          id: PAYMENT_A,
          clinicId: CLINIC_A,
          patientId: PATIENT_A1,
          branchId: BRANCH_A,
          cashboxSessionId: BOX_A,
          amountPiastres: 15000,
          method: "cash",
          receivedBy: USER_A,
          receiptNo: "RCP-REV-A1",
          requestKey: REQ_3,
        },
        {
          id: PAYMENT_A2,
          clinicId: CLINIC_A,
          patientId: PATIENT_A2,
          branchId: BRANCH_A,
          amountPiastres: 5000,
          method: "card",
          receivedBy: USER_A,
          receiptNo: "RCP-REV-A2",
          requestKey: REQ_4,
        },
      ])
      await tx.orm.insert(paymentRefunds).values({
        id: REFUND_A,
        clinicId: CLINIC_A,
        patientId: PATIENT_A1,
        paymentId: PAYMENT_A,
        cashboxSessionId: BOX_A,
        amountPiastres: 1000,
        reason: "استرداد جزئي",
        createdBy: USER_A,
        requestKey: REQ_5,
      })
      await tx.orm.insert(chargeVoids).values({
        id: VOID_A,
        clinicId: CLINIC_A,
        patientId: PATIENT_A1,
        chargeId: CHARGE_A,
        amountPiastres: 20000,
        reason: "إلغاء فاتورة",
        createdBy: USER_A,
        requestKey: REQ_6,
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
        pricePiastres: 20000,
      })
      await tx.orm.insert(cashboxSessions).values({
        id: BOX_B,
        clinicId: CLINIC_B,
        branchId: BRANCH_B,
        userId: USER_B,
        openedAt: T0900,
      })
      await tx.orm.insert(charges).values({
        id: CHARGE_B,
        clinicId: CLINIC_B,
        patientId: PATIENT_B,
        serviceId: SERVICE_B,
        amountPiastres: 20000,
        createdBy: USER_B,
        requestKey: REQ_1,
      })
      await tx.orm.insert(payments).values({
        id: PAYMENT_B,
        clinicId: CLINIC_B,
        patientId: PATIENT_B,
        branchId: BRANCH_B,
        cashboxSessionId: BOX_B,
        amountPiastres: 20000,
        method: "cash",
        receivedBy: USER_B,
        receiptNo: "RCP-REV-B1",
        requestKey: REQ_2,
      })
      await tx.orm.insert(paymentRefunds).values({
        id: REFUND_B,
        clinicId: CLINIC_B,
        patientId: PATIENT_B,
        paymentId: PAYMENT_B,
        cashboxSessionId: BOX_B,
        amountPiastres: 1000,
        reason: "استرداد",
        createdBy: USER_B,
        requestKey: REQ_3,
      })
      await tx.orm.insert(chargeVoids).values({
        id: VOID_B,
        clinicId: CLINIC_B,
        patientId: PATIENT_B,
        chargeId: CHARGE_B,
        amountPiastres: 20000,
        reason: "إلغاء",
        createdBy: USER_B,
        requestKey: REQ_4,
      })
    })
  })

  afterAll(async () => {
    await testDb?.close()
  })

  it("audits all tenant tables including payment_refunds and charge_voids", async () => {
    await verifyAllTenantTables(testDb)
  })

  it("passes the M1 tenant isolation matrix on append-only payment_refunds and charge_voids", async () => {
    await verifyTenantIsolation(testDb, {
      table: "payment_refunds",
      clinicA: CLINIC_A,
      clinicB: CLINIC_B,
      rowIdA: REFUND_A,
      rowIdB: REFUND_B,
      appendOnly: true,
      updateColumn: "reason",
      foreignInsert: {
        id: REFUND_B2,
        clinic_id: CLINIC_B,
        patient_id: PATIENT_B,
        payment_id: PAYMENT_B,
        cashbox_session_id: BOX_B,
        amount_piastres: 500,
        reason: "Foreign Refund",
        created_by: USER_B,
        request_key: REQ_9,
      },
    })

    await verifyTenantIsolation(testDb, {
      table: "charge_voids",
      clinicA: CLINIC_A,
      clinicB: CLINIC_B,
      rowIdA: VOID_A,
      rowIdB: VOID_B,
      appendOnly: true,
      updateColumn: "reason",
      foreignInsert: {
        id: VOID_B2,
        clinic_id: CLINIC_B,
        patient_id: PATIENT_B,
        charge_id: CHARGE_B,
        amount_piastres: 20000,
        reason: "Foreign Void",
        created_by: USER_B,
        request_key: REQ_9,
      },
    })
  })

  it("exposes cross-tenant payment_refunds in disposable negative control without RLS", async () => {
    await verifyIsolationWithoutRls(testDb, "payment_refunds", [
      REFUND_A,
      REFUND_B,
    ])
  })

  it("rejects cross-tenant, same-tenant wrong-patient, and clinic B actor/box references with 23503", async () => {
    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(paymentRefunds).values({
          id: REFUND_TEMP,
          clinicId: CLINIC_A,
          patientId: PATIENT_A1,
          paymentId: PAYMENT_A2,
          amountPiastres: 100,
          reason: "Wrong patient payment",
          createdBy: USER_A,
          requestKey: REQ_7,
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23503")

    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(paymentRefunds).values({
          id: REFUND_TEMP,
          clinicId: CLINIC_A,
          patientId: PATIENT_B,
          paymentId: PAYMENT_B,
          amountPiastres: 100,
          reason: "Cross-tenant payment",
          createdBy: USER_A,
          requestKey: REQ_7,
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23503")

    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(paymentRefunds).values({
          id: REFUND_TEMP,
          clinicId: CLINIC_A,
          patientId: PATIENT_A1,
          paymentId: PAYMENT_A,
          cashboxSessionId: BOX_B,
          amountPiastres: 100,
          reason: "Cross-tenant box",
          createdBy: USER_A,
          requestKey: REQ_7,
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23503")

    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(chargeVoids).values({
          id: VOID_TEMP,
          clinicId: CLINIC_A,
          patientId: PATIENT_A1,
          chargeId: CHARGE_A2,
          amountPiastres: 0,
          reason: "Wrong patient charge",
          createdBy: USER_A,
          requestKey: REQ_7,
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23503")

    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(chargeVoids).values({
          id: VOID_TEMP,
          clinicId: CLINIC_A,
          patientId: PATIENT_A2,
          chargeId: CHARGE_A2,
          amountPiastres: 0,
          reason: "Cross-tenant actor",
          createdBy: USER_B,
          requestKey: REQ_7,
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23503")
  })

  it("rejects empty, padded, or overlong reasons and 0/-1 refunds (23514) while allowing 1 piastre refund", async () => {
    for (const badReason of ["", " padded", "padded ", "x".repeat(301)]) {
      await expect(
        testDb.database.transaction(async (tx) => {
          await tx.setRole("clinic_app")
          await tx.setLocal("app.clinic_id", CLINIC_A)
          await tx.orm.insert(paymentRefunds).values({
            id: REFUND_TEMP,
            clinicId: CLINIC_A,
            patientId: PATIENT_A2,
            paymentId: PAYMENT_A2,
            amountPiastres: 100,
            reason: badReason,
            createdBy: USER_A,
            requestKey: REQ_7,
          })
        }),
      ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23514")

      await expect(
        testDb.database.transaction(async (tx) => {
          await tx.setRole("clinic_app")
          await tx.setLocal("app.clinic_id", CLINIC_A)
          await tx.orm.insert(chargeVoids).values({
            id: VOID_TEMP,
            clinicId: CLINIC_A,
            patientId: PATIENT_A2,
            chargeId: CHARGE_A2,
            amountPiastres: 0,
            reason: badReason,
            createdBy: USER_A,
            requestKey: REQ_7,
          })
        }),
      ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23514")
    }

    for (const badAmount of [0, -1]) {
      await expect(
        testDb.database.transaction(async (tx) => {
          await tx.setRole("clinic_app")
          await tx.setLocal("app.clinic_id", CLINIC_A)
          await tx.orm.insert(paymentRefunds).values({
            id: REFUND_TEMP,
            clinicId: CLINIC_A,
            patientId: PATIENT_A2,
            paymentId: PAYMENT_A2,
            amountPiastres: badAmount,
            reason: "سبب صحيح",
            createdBy: USER_A,
            requestKey: REQ_7,
          })
        }),
      ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23514")
    }

    try {
      await testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        const inserted = await tx.orm
          .insert(paymentRefunds)
          .values({
            id: REFUND_TEMP,
            clinicId: CLINIC_A,
            patientId: PATIENT_A2,
            paymentId: PAYMENT_A2,
            amountPiastres: 1,
            reason: "استرداد قرش واحد",
            createdBy: USER_A,
            requestKey: REQ_7,
          })
          .returning()
        expect(inserted[0]?.amountPiastres).toBe(1)
      })
    } finally {
      await testDb.admin.query(
        "DELETE FROM public.payment_refunds WHERE id = $1",
        [REFUND_TEMP],
      )
    }
  })

  it("allows zero-value full void and rejects negative void with 23514", async () => {
    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(chargeVoids).values({
          id: VOID_TEMP,
          clinicId: CLINIC_A,
          patientId: PATIENT_A2,
          chargeId: CHARGE_A2,
          amountPiastres: -1,
          reason: "سالب",
          createdBy: USER_A,
          requestKey: REQ_8,
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23514")

    try {
      await testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        const inserted = await tx.orm
          .insert(chargeVoids)
          .values({
            id: VOID_ZERO,
            clinicId: CLINIC_A,
            patientId: PATIENT_A2,
            chargeId: CHARGE_A2,
            amountPiastres: 0,
            reason: "إلغاء فاتورة مجانية",
            createdBy: USER_A,
            requestKey: REQ_8,
          })
          .returning()
        expect(inserted[0]?.amountPiastres).toBe(0)
      })
    } finally {
      await testDb.admin.query(
        "DELETE FROM public.charge_voids WHERE id = $1",
        [VOID_ZERO],
      )
    }
  })

  it("rejects second void for the same charge and duplicate actor request_key with 23505", async () => {
    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(chargeVoids).values({
          id: VOID_TEMP,
          clinicId: CLINIC_A,
          patientId: PATIENT_A1,
          chargeId: CHARGE_A,
          amountPiastres: 20000,
          reason: "إلغاء مكرر",
          createdBy: USER_A,
          requestKey: REQ_10,
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23505")

    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(paymentRefunds).values({
          id: REFUND_TEMP,
          clinicId: CLINIC_A,
          patientId: PATIENT_A1,
          paymentId: PAYMENT_A,
          amountPiastres: 500,
          reason: "إعادة إرسال",
          createdBy: USER_A,
          requestKey: REQ_5,
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23505")

    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(chargeVoids).values({
          id: VOID_TEMP,
          clinicId: CLINIC_A,
          patientId: PATIENT_A2,
          chargeId: CHARGE_A2,
          amountPiastres: 0,
          reason: "إعادة إرسال",
          createdBy: USER_A,
          requestKey: REQ_6,
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23505")
  })

  it("verifies clinic_app holds no write grants on catalogs and no grants on credential tables", async () => {
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      const privs = await tx.query<{
        icd_write: boolean
        users_any: boolean
        resets_any: boolean
        limits_any: boolean
      }>(
        `SELECT
           has_table_privilege('clinic_app', 'public.icd10_codes'::regclass, 'INSERT, UPDATE, DELETE') AS icd_write,
           has_table_privilege('clinic_app', 'public.users'::regclass, 'SELECT, INSERT, UPDATE, DELETE') AS users_any,
           has_table_privilege('clinic_app', 'public.staff_password_resets'::regclass, 'SELECT, INSERT, UPDATE, DELETE') AS resets_any,
           has_table_privilege('clinic_app', 'public.sign_in_limits'::regclass, 'SELECT, INSERT, UPDATE, DELETE') AS limits_any`,
      )
      expect(privs.rows[0]).toEqual({
        icd_write: false,
        users_any: false,
        resets_any: false,
        limits_any: false,
      })
    })
  })
})
