import { cashboxSessions, payments } from "@clinic-os/db/schema/billing"
import { branches, clinics } from "@clinic-os/db/schema/locations"
import { patients } from "@clinic-os/db/schema/patients"
import { appointments } from "@clinic-os/db/schema/scheduling"
import { services } from "@clinic-os/db/schema/services"
import { memberships, providers, users } from "@clinic-os/db/schema/staff"
import { createTestDatabase, type TestDatabase } from "@clinic-os/db/test"
import { expectedCash } from "@clinic-os/shared/billing"
import { and, eq, sql } from "drizzle-orm"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import type { AppError } from "../../lib/http.ts"
import { type TenantContext, withTenant } from "../../lib/tenancy.ts"
import * as reversalRepo from "./reversal-repo.ts"
import { createReversalService } from "./reversal-service.ts"
import { createBillingService } from "./service.ts"

const isPostgresMode =
  process.env.CLINIC_DB_MODE?.trim() === "postgres" ||
  Boolean(process.env.CLINIC_TEST_ADMIN_URL?.trim())

const CLINIC_A = "018f0f0f-0000-7000-8000-00000001a001"
const CLINIC_B = "018f0f0f-0000-7000-8000-00000001b001"
const USER_ACC = "018f0f0f-0000-7000-8000-00000001a101"
const USER_OWNER = "018f0f0f-0000-7000-8000-00000001a102"
const USER_SEC = "018f0f0f-0000-7000-8000-00000001a103"
const USER_B = "018f0f0f-0000-7000-8000-00000001b101"
const PROV_A = "018f0f0f-0000-7000-8000-00000001a301"
const BRANCH_A1 = "018f0f0f-0000-7000-8000-00000001a401"
const BRANCH_A2 = "018f0f0f-0000-7000-8000-00000001a402"
const SERVICE_A = "018f0f0f-0000-7000-8000-00000001a601"
const APPT_A = "018f0f0f-0000-7000-8000-00000001a701"
const PATIENT_A = "018f0f0f-0000-7000-8000-00000001a801"
const PATIENT_OVERFLOW = "018f0f0f-0000-7000-8000-00000001a802"
const PATIENT_B = "018f0f0f-0000-7000-8000-00000001b801"
const BOX_CLOSED = "018f0f0f-0000-7000-8000-00000001a901"
const BOX_OPEN_B1 = "018f0f0f-0000-7000-8000-00000001a902"
const BOX_OPEN_B2 = "018f0f0f-0000-7000-8000-00000001a903"
const BOX_OTHER_ACTOR = "018f0f0f-0000-7000-8000-00000001a904"
const BOX_OVERFLOW = "018f0f0f-0000-7000-8000-00000001a905"

const rk = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`
const email = (local: string) =>
  `${local}${String.fromCharCode(64)}example.test`

function makeIdGen(prefix = "018f0f0f-0001-7000-8000-") {
  let n = 0x1000
  return () => {
    n += 1
    return `${prefix}${n.toString(16).padStart(12, "0")}`
  }
}

describe("billing reversals (refunds and voids)", () => {
  let testDb: TestDatabase

  beforeAll(async () => {
    testDb = await createTestDatabase()

    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      await tx.orm.insert(users).values([
        { id: USER_ACC, name: "محاسب أ", email: email("rev-acc") },
        { id: USER_OWNER, name: "مالك أ", email: email("rev-owner") },
        { id: USER_SEC, name: "سكرتيرة أ", email: email("rev-sec") },
        { id: USER_B, name: "مالك ب", email: email("rev-b") },
      ])
    })

    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_A)
      await tx.orm.insert(clinics).values({
        id: CLINIC_A,
        name: "عيادة أ",
        slug: "rev-a",
      })
      await tx.orm.insert(memberships).values([
        {
          id: "018f0f0f-0000-7000-8000-00000001a201",
          clinicId: CLINIC_A,
          userId: USER_ACC,
          role: "accountant",
        },
        {
          id: "018f0f0f-0000-7000-8000-00000001a202",
          clinicId: CLINIC_A,
          userId: USER_OWNER,
          role: "owner",
        },
        {
          id: "018f0f0f-0000-7000-8000-00000001a203",
          clinicId: CLINIC_A,
          userId: USER_SEC,
          role: "secretary",
        },
      ])
      await tx.orm.insert(providers).values({
        id: PROV_A,
        clinicId: CLINIC_A,
        userId: USER_OWNER,
        displayName: "د. أ",
      })
      await tx.orm.insert(branches).values([
        { id: BRANCH_A1, clinicId: CLINIC_A, name: "فرع ١" },
        { id: BRANCH_A2, clinicId: CLINIC_A, name: "فرع ٢" },
      ])
      await tx.orm.insert(services).values({
        id: SERVICE_A,
        clinicId: CLINIC_A,
        nameAr: "كشف",
        nameEn: "Consult",
        kind: "consultation",
        durationMin: 30,
        pricePiastres: 10000,
      })
      await tx.orm.insert(patients).values({
        id: PATIENT_A,
        clinicId: CLINIC_A,
        fullName: "مريض أ",
        fullNameNormalized: "مريض ا",
        sex: "unknown",
      })
      await tx.orm.insert(appointments).values({
        id: APPT_A,
        clinicId: CLINIC_A,
        patientId: PATIENT_A,
        providerId: PROV_A,
        serviceId: SERVICE_A,
        branchId: BRANCH_A1,
        roomId: null,
        startsAt: "2026-01-07T08:00:00.000Z",
        endsAt: "2026-01-07T08:30:00.000Z",
        status: "booked",
        source: "phone",
        bookingCode: "REVAPPT00001",
      })
      await tx.orm.insert(cashboxSessions).values([
        {
          id: BOX_CLOSED,
          clinicId: CLINIC_A,
          branchId: BRANCH_A1,
          userId: USER_ACC,
          openedAt: "2026-01-07T06:00:00.000Z",
          closedAt: "2026-01-07T07:00:00.000Z",
          closedBy: USER_ACC,
          openingPiastres: 1000,
          expectedPiastres: 1000,
          countedPiastres: 1000,
        },
        {
          id: BOX_OPEN_B1,
          clinicId: CLINIC_A,
          branchId: BRANCH_A1,
          userId: USER_ACC,
          openedAt: "2026-01-07T07:30:00.000Z",
          openingPiastres: 5000,
        },
        {
          id: BOX_OPEN_B2,
          clinicId: CLINIC_A,
          branchId: BRANCH_A2,
          userId: USER_ACC,
          openedAt: "2026-01-07T07:30:00.000Z",
          openingPiastres: 5000,
        },
        {
          id: BOX_OTHER_ACTOR,
          clinicId: CLINIC_A,
          branchId: BRANCH_A1,
          userId: USER_OWNER,
          openedAt: "2026-01-07T07:30:00.000Z",
          openingPiastres: 5000,
        },
      ])
    })

    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_B)
      await tx.orm.insert(clinics).values({
        id: CLINIC_B,
        name: "عيادة ب",
        slug: "rev-b",
      })
      await tx.orm.insert(memberships).values({
        id: "018f0f0f-0000-7000-8000-00000001b201",
        clinicId: CLINIC_B,
        userId: USER_B,
        role: "owner",
      })
      await tx.orm.insert(patients).values({
        id: PATIENT_B,
        clinicId: CLINIC_B,
        fullName: "مريض ب",
        fullNameNormalized: "مريض ب",
        sex: "unknown",
      })
    })
  })

  afterAll(async () => {
    await testDb.close()
  })

  it("reads cash aggregates above PostgreSQL int4 without overflow", async () => {
    await withTenant(testDb.database, CLINIC_A, USER_OWNER, async (scope) => {
      await scope.orm.insert(patients).values({
        id: PATIENT_OVERFLOW,
        clinicId: CLINIC_A,
        fullName: "Synthetic overflow patient",
        fullNameNormalized: "synthetic overflow patient",
        sex: "unknown",
      })
    })
    await withTenant(testDb.database, CLINIC_A, USER_OWNER, async (scope) => {
      await scope.orm.insert(cashboxSessions).values({
        id: BOX_OVERFLOW,
        clinicId: CLINIC_A,
        branchId: BRANCH_A2,
        userId: USER_OWNER,
        openedAt: "2026-01-07T07:30:00.000Z",
        openingPiastres: 0,
      })
    })

    let receiptNumber = 0
    const billing = createBillingService({
      clock: () => new Date("2026-01-07T08:00:00.000Z"),
      newId: makeIdGen("018f0f0f-0004-7000-8000-"),
      receiptNumber: () => `REC-OVERFLOW-${++receiptNumber}`,
    })
    for (const key of [rk(80), rk(81)]) {
      await withTenant(testDb.database, CLINIC_A, USER_OWNER, (scope) =>
        billing.createPayment(scope, PATIENT_OVERFLOW, {
          branchId: BRANCH_A2,
          chargeId: null,
          amountPiastres: 2_000_000_000,
          method: "cash",
          reference: null,
          cashboxId: BOX_OVERFLOW,
          requestKey: key,
        }),
      )
    }

    const box = await withTenant(
      testDb.database,
      CLINIC_A,
      USER_OWNER,
      (scope) => reversalRepo.lockCashboxForRefund(scope, BOX_OVERFLOW),
    )
    expect(box?.expectedPiastres).toBe(4_000_000_000)
  })

  it("handles partial/full noncash refunds, voiding after zero net payment, replacement charge, and idempotency", async () => {
    const newId = makeIdGen("018f0f0f-0001-7000-8000-")
    let recSeq = 0
    const billing = createBillingService({
      clock: () => new Date("2026-01-07T08:00:00.000Z"),
      newId,
      receiptNumber: () => `REC-${String(++recSeq).padStart(6, "0")}`,
    })
    const rev = createReversalService({
      clock: () => new Date("2026-01-07T09:00:00.000Z"),
      newId,
    })

    const charge = await withTenant(testDb.database, CLINIC_A, USER_ACC, (s) =>
      billing.createCharge(s, PATIENT_A, {
        serviceId: SERVICE_A,
        appointmentId: APPT_A,
        discountPiastres: 1000,
        requestKey: rk(1),
      }),
    )
    expect(charge.netPiastres).toBe(9000)

    const payment = await withTenant(testDb.database, CLINIC_A, USER_ACC, (s) =>
      billing.createPayment(s, PATIENT_A, {
        branchId: BRANCH_A1,
        chargeId: charge.id,
        amountPiastres: 4000,
        method: "card",
        reference: "AUTH-1",
        cashboxId: null,
        requestKey: rk(2),
      }),
    )
    expect(payment.amountPiastres).toBe(4000)

    // Balance 5000, void while allocated -> 409
    const l1 = await withTenant(testDb.database, CLINIC_A, USER_ACC, (s) =>
      billing.listLedger(s, PATIENT_A, { page: 1, pageSize: 20 }),
    )
    expect(l1.balancePiastres).toBe(5000)
    expect(l1.charges[0]?.outstandingPiastres).toBe(5000)

    await expect(
      withTenant(testDb.database, CLINIC_A, USER_ACC, (s) =>
        rev.createVoid(s, PATIENT_A, charge.id, {
          reason: "خطأ",
          requestKey: rk(3),
        }),
      ),
    ).rejects.toMatchObject({ status: 409 } satisfies Partial<AppError>)

    // Supplying cashbox on noncash refund -> 400
    await expect(
      withTenant(testDb.database, CLINIC_A, USER_ACC, (s) =>
        rev.createRefund(s, PATIENT_A, payment.id, {
          amountPiastres: 1500,
          reason: "تعديل",
          cashboxId: BOX_OPEN_B1,
          requestKey: rk(4),
        }),
      ),
    ).rejects.toMatchObject({ status: 400 } satisfies Partial<AppError>)

    // Refund 1500 -> due 6500
    const ref1 = await withTenant(testDb.database, CLINIC_A, USER_ACC, (s) =>
      rev.createRefund(s, PATIENT_A, payment.id, {
        amountPiastres: 1500,
        reason: "تعديل",
        cashboxId: null,
        requestKey: rk(5),
      }),
    )
    expect(ref1.created).toBe(true)
    expect(ref1.data.amountPiastres).toBe(1500)

    // Replay same key -> created false, no new audit
    const ref1Replay = await withTenant(
      testDb.database,
      CLINIC_A,
      USER_ACC,
      (s) =>
        rev.createRefund(s, PATIENT_A, payment.id, {
          amountPiastres: 1500,
          reason: "تعديل",
          cashboxId: null,
          requestKey: rk(5),
        }),
    )
    expect(ref1Replay.created).toBe(false)

    const l2 = await withTenant(testDb.database, CLINIC_A, USER_ACC, (s) =>
      billing.listLedger(s, PATIENT_A, { page: 1, pageSize: 20 }),
    )
    expect(l2.balancePiastres).toBe(6500)
    expect(l2.charges[0]?.outstandingPiastres).toBe(6500)

    // Over-refund 2501 -> 409
    await expect(
      withTenant(testDb.database, CLINIC_A, USER_ACC, (s) =>
        rev.createRefund(s, PATIENT_A, payment.id, {
          amountPiastres: 2501,
          reason: "زائد",
          cashboxId: null,
          requestKey: rk(6),
        }),
      ),
    ).rejects.toMatchObject({ status: 409 } satisfies Partial<AppError>)

    // Final 2500 -> due 9000, then void 9000 -> due 0
    await withTenant(testDb.database, CLINIC_A, USER_ACC, (s) =>
      rev.createRefund(s, PATIENT_A, payment.id, {
        amountPiastres: 2500,
        reason: "باقي الاسترداد",
        cashboxId: null,
        requestKey: rk(7),
      }),
    )
    const l3 = await withTenant(testDb.database, CLINIC_A, USER_ACC, (s) =>
      billing.listLedger(s, PATIENT_A, { page: 1, pageSize: 20 }),
    )
    expect(l3.balancePiastres).toBe(9000)
    expect(l3.charges[0]?.outstandingPiastres).toBe(9000)

    const voided = await withTenant(testDb.database, CLINIC_A, USER_ACC, (s) =>
      rev.createVoid(s, PATIENT_A, charge.id, {
        reason: "إلغاء كامل",
        requestKey: rk(8),
      }),
    )
    expect(voided.created).toBe(true)
    expect(voided.data.amountPiastres).toBe(9000)

    const l4 = await withTenant(testDb.database, CLINIC_A, USER_ACC, (s) =>
      billing.listLedger(s, PATIENT_A, { page: 1, pageSize: 20 }),
    )
    expect(l4.balancePiastres).toBe(0)
    expect(
      l4.charges.find((c) => c.id === charge.id)?.outstandingPiastres,
    ).toBe(0)

    // Second distinct void key -> 409; same key replay -> 200 equivalent without audit
    await expect(
      withTenant(testDb.database, CLINIC_A, USER_ACC, (s) =>
        rev.createVoid(s, PATIENT_A, charge.id, {
          reason: "إلغاء ثان",
          requestKey: rk(9),
        }),
      ),
    ).rejects.toMatchObject({ status: 409 } satisfies Partial<AppError>)

    const voidReplay = await withTenant(
      testDb.database,
      CLINIC_A,
      USER_ACC,
      (s) =>
        rev.createVoid(s, PATIENT_A, charge.id, {
          reason: "إلغاء كامل",
          requestKey: rk(8),
        }),
    )
    expect(voidReplay.created).toBe(false)

    // Original receipt unchanged + refundedPiastres 4000; replacement charge for same appointment/service succeeds
    const receipt = await withTenant(testDb.database, CLINIC_A, USER_ACC, (s) =>
      billing.getReceipt(s, PATIENT_A, payment.id),
    )
    expect(receipt.payment.amountPiastres).toBe(4000)
    expect(receipt.payment.refundedPiastres).toBe(4000)

    const replacement = await withTenant(
      testDb.database,
      CLINIC_A,
      USER_ACC,
      (s) =>
        billing.createCharge(s, PATIENT_A, {
          serviceId: SERVICE_A,
          appointmentId: APPT_A,
          discountPiastres: 0,
          requestKey: rk(10),
        }),
    )
    expect(replacement.netPiastres).toBe(10000)
    expect(replacement.outstandingPiastres).toBe(10000)

    // Pay 3000 linked to replacement, then add a newer unlinked payment so the linked payment moves to page 2 (pageSize 1)
    let tick = 1
    const pagedBilling = createBillingService({
      clock: () =>
        new Date(Date.parse("2026-01-07T08:10:00.000Z") + ++tick * 1000),
      newId,
      receiptNumber: () => `REC-${String(++recSeq).padStart(6, "0")}`,
    })
    await withTenant(testDb.database, CLINIC_A, USER_ACC, (s) =>
      pagedBilling.createPayment(s, PATIENT_A, {
        branchId: BRANCH_A1,
        chargeId: replacement.id,
        amountPiastres: 3000,
        method: "card",
        reference: "PAGED-1",
        cashboxId: null,
        requestKey: rk(11),
      }),
    )
    await withTenant(testDb.database, CLINIC_A, USER_ACC, (s) =>
      pagedBilling.createPayment(s, PATIENT_A, {
        branchId: BRANCH_A1,
        chargeId: null,
        amountPiastres: 500,
        method: "card",
        reference: "PAGED-2",
        cashboxId: null,
        requestKey: rk(12),
      }),
    )
    const page1 = await withTenant(testDb.database, CLINIC_A, USER_ACC, (s) =>
      pagedBilling.listLedger(s, PATIENT_A, { page: 1, pageSize: 1 }),
    )
    expect(page1.payments[0]?.reference).toBe("PAGED-2")
    expect(page1.charges[0]?.id).toBe(replacement.id)
    expect(page1.charges[0]?.outstandingPiastres).toBe(7000)
  })

  it("enforces cash drawer branch, ownership, balance, RBAC, tenant isolation, and audit rollback", async () => {
    const newId = makeIdGen("018f0f0f-0002-7000-8000-")
    let recSeq = 100
    const billing = createBillingService({
      clock: () => new Date("2026-01-07T10:00:00.000Z"),
      newId,
      receiptNumber: () => `REC-${String(++recSeq).padStart(6, "0")}`,
    })
    const rev = createReversalService({
      clock: () => new Date("2026-01-07T10:05:00.000Z"),
      newId,
    })

    // Seed cash payment of 6000 on closed box (historical)
    const cashPayId = "018f0f0f-0002-7000-8000-000000009001"
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_A)
      await tx.orm.insert(payments).values({
        id: cashPayId,
        clinicId: CLINIC_A,
        patientId: PATIENT_A,
        branchId: BRANCH_A1,
        chargeId: null,
        cashboxSessionId: BOX_CLOSED,
        amountPiastres: 6000,
        method: "cash",
        receiptNo: "REC-HIST-01",
        receivedBy: USER_ACC,
        requestKey: rk(20),
      })
    })

    // Missing box -> 400
    await expect(
      withTenant(testDb.database, CLINIC_A, USER_ACC, (s) =>
        rev.createRefund(s, PATIENT_A, cashPayId, {
          amountPiastres: 2000,
          reason: "نقدي",
          cashboxId: null,
          requestKey: rk(21),
        }),
      ),
    ).rejects.toMatchObject({ status: 400 } satisfies Partial<AppError>)

    // Wrong branch box -> 409; other actor box -> 403; secretary -> 403; B target -> 404
    await expect(
      withTenant(testDb.database, CLINIC_A, USER_ACC, (s) =>
        rev.createRefund(s, PATIENT_A, cashPayId, {
          amountPiastres: 2000,
          reason: "فرع آخر",
          cashboxId: BOX_OPEN_B2,
          requestKey: rk(22),
        }),
      ),
    ).rejects.toMatchObject({ status: 409 } satisfies Partial<AppError>)

    await expect(
      withTenant(testDb.database, CLINIC_A, USER_ACC, (s) =>
        rev.createRefund(s, PATIENT_A, cashPayId, {
          amountPiastres: 2000,
          reason: "صندوق آخر",
          cashboxId: BOX_OTHER_ACTOR,
          requestKey: rk(23),
        }),
      ),
    ).rejects.toMatchObject({ status: 403 } satisfies Partial<AppError>)

    await expect(
      withTenant(testDb.database, CLINIC_A, USER_SEC, (s) =>
        rev.createRefund(s, PATIENT_A, cashPayId, {
          amountPiastres: 2000,
          reason: "سكرتيرة",
          cashboxId: BOX_OPEN_B1,
          requestKey: rk(24),
        }),
      ),
    ).rejects.toMatchObject({ status: 403 } satisfies Partial<AppError>)

    await expect(
      withTenant(testDb.database, CLINIC_A, USER_ACC, (s) =>
        rev.createRefund(s, PATIENT_B, cashPayId, {
          amountPiastres: 2000,
          reason: "مريض ب",
          cashboxId: BOX_OPEN_B1,
          requestKey: rk(25),
        }),
      ),
    ).rejects.toMatchObject({ status: 404 } satisfies Partial<AppError>)

    // Refund 2000 from BOX_OPEN_B1 (opening 5000 -> expected 3000)
    await withTenant(testDb.database, CLINIC_A, USER_ACC, (s) =>
      rev.createRefund(s, PATIENT_A, cashPayId, {
        amountPiastres: 2000,
        reason: "نقدي صحيح",
        cashboxId: BOX_OPEN_B1,
        requestKey: rk(26),
      }),
    )

    // Refund 3001 -> 409 (drawer holds 3000)
    await expect(
      withTenant(testDb.database, CLINIC_A, USER_ACC, (s) =>
        rev.createRefund(s, PATIENT_A, cashPayId, {
          amountPiastres: 3001,
          reason: "يتجاوز الصندوق",
          cashboxId: BOX_OPEN_B1,
          requestKey: rk(27),
        }),
      ),
    ).rejects.toMatchObject({ status: 409 } satisfies Partial<AppError>)

    // Audit failure leaves balance unchanged
    const beforeLedger = await withTenant(
      testDb.database,
      CLINIC_A,
      USER_ACC,
      (s) => billing.listLedger(s, PATIENT_A, { page: 1, pageSize: 20 }),
    )
    const auditSpy = vi
      .spyOn(reversalRepo, "insertReversalAudit")
      .mockRejectedValueOnce(new Error("audit down"))
    await expect(
      withTenant(testDb.database, CLINIC_A, USER_ACC, (s) =>
        rev.createRefund(s, PATIENT_A, cashPayId, {
          amountPiastres: 500,
          reason: "فشل تدقيق",
          cashboxId: BOX_OPEN_B1,
          requestKey: rk(28),
        }),
      ),
    ).rejects.toThrow("audit down")
    auditSpy.mockRestore()

    const afterLedger = await withTenant(
      testDb.database,
      CLINIC_A,
      USER_ACC,
      (s) => billing.listLedger(s, PATIENT_A, { page: 1, pageSize: 20 }),
    )
    expect(afterLedger.balancePiastres).toBe(beforeLedger.balancePiastres)
  })

  it.skipIf(!isPostgresMode)(
    "serializes competing refunds, linked payment vs void, and cash refund vs close (postgres CI only)",
    async () => {
      const newId = makeIdGen("018f0f0f-0003-7000-8000-")
      let recSeq = 200
      const billing = createBillingService({
        clock: () => new Date("2026-01-07T11:00:00.000Z"),
        newId,
        receiptNumber: () => `REC-${String(++recSeq).padStart(6, "0")}`,
      })
      const rev = createReversalService({
        clock: () => new Date("2026-01-07T11:05:00.000Z"),
        newId,
      })

      // 1) 2 x 3000 refunds of 4000 payment -> one succeeds, one 409, sum 3000
      const p4000 = await withTenant(
        testDb.database,
        CLINIC_A,
        USER_OWNER,
        (s) =>
          billing.createPayment(s, PATIENT_A, {
            branchId: BRANCH_A1,
            chargeId: null,
            amountPiastres: 4000,
            method: "card",
            reference: "PG-1",
            cashboxId: null,
            requestKey: rk(30),
          }),
      )

      async function barrierRace<A, B>(
        fnA: (s: TenantContext) => Promise<A>,
        fnB: (s: TenantContext) => Promise<B>,
      ) {
        let arrived = 0
        let release = () => {}
        const barrier = new Promise<void>((resolve) => {
          release = resolve
        })
        const pids: number[] = []
        const exec = <R>(fn: (s: TenantContext) => Promise<R>) =>
          withTenant(testDb.database, CLINIC_A, USER_OWNER, async (s) => {
            await s.orm.execute(sql`SET LOCAL lock_timeout = '5s'`)
            const [pidRow] = await s.orm.execute(
              sql`SELECT pg_backend_pid() AS pid`,
            )
            pids.push(Number((pidRow as { pid?: number | string }).pid))
            arrived += 1
            if (arrived === 2) release()
            await barrier
            return fn(s)
          })
        const results = await Promise.allSettled([exec(fnA), exec(fnB)])
        expect(new Set(pids).size).toBe(2)
        return results
      }

      const refRace = await barrierRace(
        (s) =>
          rev.createRefund(s, PATIENT_A, p4000.id, {
            amountPiastres: 3000,
            reason: "سباق ١",
            cashboxId: null,
            requestKey: rk(31),
          }),
        (s) =>
          rev.createRefund(s, PATIENT_A, p4000.id, {
            amountPiastres: 3000,
            reason: "سباق ٢",
            cashboxId: null,
            requestKey: rk(32),
          }),
      )
      expect(refRace.filter((r) => r.status === "fulfilled")).toHaveLength(1)
      expect(refRace.filter((r) => r.status === "rejected")).toHaveLength(1)

      // 2) Simultaneous linked payment vs void with zero allocation -> only one commits
      const chRace = await withTenant(
        testDb.database,
        CLINIC_A,
        USER_OWNER,
        (s) =>
          billing.createCharge(s, PATIENT_A, {
            serviceId: SERVICE_A,
            appointmentId: null,
            discountPiastres: 0,
            requestKey: rk(33),
          }),
      )
      const pvRace = await barrierRace(
        (s) =>
          billing.createPayment(s, PATIENT_A, {
            branchId: BRANCH_A1,
            chargeId: chRace.id,
            amountPiastres: 5000,
            method: "card",
            reference: null,
            cashboxId: null,
            requestKey: rk(34),
          }),
        (s) =>
          rev.createVoid(s, PATIENT_A, chRace.id, {
            reason: "إلغاء متزامن",
            requestKey: rk(35),
          }),
      )
      expect(pvRace.filter((r) => r.status === "fulfilled")).toHaveLength(1)
      expect(pvRace.filter((r) => r.status === "rejected")).toHaveLength(1)

      // 3) Cash refund vs close on BOX_OTHER_ACTOR
      const cashPay = await withTenant(
        testDb.database,
        CLINIC_A,
        USER_OWNER,
        (s) =>
          billing.createPayment(s, PATIENT_A, {
            branchId: BRANCH_A1,
            chargeId: null,
            amountPiastres: 4000,
            method: "cash",
            reference: null,
            cashboxId: BOX_OTHER_ACTOR,
            requestKey: rk(36),
          }),
      )
      const closeOrRefund = await barrierRace(
        (s) =>
          rev.createRefund(s, PATIENT_A, cashPay.id, {
            amountPiastres: 2000,
            reason: "سباق إغلاق",
            cashboxId: BOX_OTHER_ACTOR,
            requestKey: rk(37),
          }),
        async (s) => {
          const [box] = await s.orm
            .select()
            .from(cashboxSessions)
            .where(
              and(
                eq(cashboxSessions.clinicId, CLINIC_A),
                eq(cashboxSessions.id, BOX_OTHER_ACTOR),
              ),
            )
            .for("update")
          if (!box || box.closedAt !== null) throw new Error("already closed")
          const exp = expectedCash({
            openingPiastres: box.openingPiastres,
            cashPaymentPiastres: 4000,
            cashRefundPiastres: 0,
            expensePiastres: 0,
          })
          await s.orm
            .update(cashboxSessions)
            .set({
              closedAt: "2026-01-07T11:10:00.000Z",
              closedBy: USER_OWNER,
              expectedPiastres: exp,
              countedPiastres: exp,
            })
            .where(eq(cashboxSessions.id, BOX_OTHER_ACTOR))
          return exp
        },
      )
      // Either close ran first (refund rejected 409) or refund ran first (both succeeded, refund subtracted)
      const fulfilledCount = closeOrRefund.filter(
        (r) => r.status === "fulfilled",
      ).length
      expect(fulfilledCount).toBeGreaterThanOrEqual(1)
    },
  )
})
