import { describe, expect, it } from "vitest"
import {
  bigintToSafeSigned,
  billingPatientListSchema,
  billingPatientQuerySchema,
  cashboxCloseSchema,
  cashboxOpenSchema,
  cashboxSchema,
  cashDifference,
  chargeCreateSchema,
  chargeDtoSchema,
  chargeOutstandingPiastres,
  correctedBalance,
  dailyReportSchema,
  expectedCash,
  expenseCreateSchema,
  expenseDtoSchema,
  ledgerSchema,
  paymentCreateSchema,
  paymentDtoSchema,
  receiptSchema,
  refundCreateSchema,
  refundDtoSchema,
  signedAmountSchema,
  voidCreateSchema,
  voidDtoSchema,
} from "./billing.ts"

const idA = "018f0000-0000-7000-8000-000000000001"
const idB = "018f0000-0000-7000-8000-000000000002"
const instant = "2026-01-07T09:00:00.000Z"
const requestKey = "6f1d2c3b-4a5b-4c6d-8e7f-9a0b1c2d3e4f"

const nonCashRows = [
  { method: "card", paymentPiastres: 0, refundPiastres: 0 },
  { method: "transfer", paymentPiastres: 0, refundPiastres: 0 },
  { method: "wallet", paymentPiastres: 0, refundPiastres: 0 },
  { method: "instapay", paymentPiastres: 0, refundPiastres: 0 },
]

const cashboxDto = {
  id: idA,
  branchId: idB,
  userId: idA,
  closedBy: null,
  openedAt: instant,
  closedAt: null,
  openingPiastres: 0,
  expectedPiastres: 0,
  countedPiastres: null,
  differencePiastres: null,
}

const paymentDto = {
  id: idA,
  branchId: idB,
  chargeId: null,
  amountPiastres: 100,
  method: "card",
  cashboxId: null,
  reference: null,
  receiptNo: "R-1",
  receivedBy: null,
  refundedPiastres: 0,
  createdAt: instant,
}

describe("money aggregates", () => {
  it("matches the corrected balance examples", () => {
    expect(
      correctedBalance({
        chargesPiastres: 10000,
        discountPiastres: 1000,
        voidedPiastres: 4000,
        paymentsPiastres: 9000,
        refundedPiastres: 4000,
      }),
    ).toBe(0)
    expect(
      correctedBalance({
        chargesPiastres: 0,
        discountPiastres: 0,
        voidedPiastres: 0,
        paymentsPiastres: 300,
        refundedPiastres: 0,
      }),
    ).toBe(-300)
  })

  it("matches the expected cash example", () => {
    expect(
      expectedCash({
        openingPiastres: 10000,
        cashPaymentPiastres: 7000,
        cashRefundPiastres: 2000,
        expensePiastres: 1000,
      }),
    ).toBe(14000)
  })

  it("matches the cash difference example", () => {
    expect(cashDifference(13990, 14000)).toBe(-10)
    expect(cashDifference(14000, 14000)).toBe(0)
  })

  it("rejects an unsafe BigInt conversion", () => {
    expect(() => bigintToSafeSigned(9007199254740992n)).toThrow(RangeError)
    expect(() => bigintToSafeSigned(-9007199254740992n)).toThrow(RangeError)
    expect(bigintToSafeSigned(-1n)).toBe(-1)
    expect(bigintToSafeSigned(9007199254740991n)).toBe(9007199254740991)
  })

  it("rejects an unsafe balance result", () => {
    expect(() =>
      correctedBalance({
        chargesPiastres: Number.MAX_SAFE_INTEGER,
        discountPiastres: 0,
        voidedPiastres: 0,
        paymentsPiastres: -Number.MAX_SAFE_INTEGER,
        refundedPiastres: Number.MAX_SAFE_INTEGER,
      }),
    ).toThrow(RangeError)
  })

  it("accepts a signed aggregate and rejects a fraction", () => {
    expect(signedAmountSchema.safeParse(-1).success).toBe(true)
    expect(signedAmountSchema.safeParse(1.5).success).toBe(false)
  })
})

describe("create contracts", () => {
  it("canonicalizes an optional appointment and discount", () => {
    expect(chargeCreateSchema.parse({ serviceId: idA, requestKey })).toEqual({
      serviceId: idA,
      appointmentId: null,
      discountPiastres: 0,
      requestKey,
    })
  })

  it("rejects a caller-supplied charge amount", () => {
    expect(
      chargeCreateSchema.safeParse({
        serviceId: idA,
        requestKey,
        amountPiastres: 100,
      }).success,
    ).toBe(false)
  })

  it("rejects a negative or fractional discount", () => {
    expect(
      chargeCreateSchema.safeParse({
        serviceId: idA,
        requestKey,
        discountPiastres: -1,
      }).success,
    ).toBe(false)
    expect(
      chargeCreateSchema.safeParse({
        serviceId: idA,
        requestKey,
        discountPiastres: 1.5,
      }).success,
    ).toBe(false)
  })

  it("requires a cashbox for cash and forbids it for card", () => {
    const base = {
      branchId: idB,
      amountPiastres: 500,
      requestKey,
    }
    expect(
      paymentCreateSchema.safeParse({ ...base, method: "cash" }).success,
    ).toBe(false)
    expect(
      paymentCreateSchema.safeParse({
        ...base,
        method: "cash",
        cashboxId: idA,
      }).success,
    ).toBe(true)
    expect(
      paymentCreateSchema.safeParse({
        ...base,
        method: "card",
        cashboxId: idA,
      }).success,
    ).toBe(false)
  })

  it("canonicalizes an empty payment reference and charge to null", () => {
    expect(
      paymentCreateSchema.parse({
        branchId: idB,
        amountPiastres: 500,
        method: "card",
        requestKey,
      }),
    ).toEqual({
      branchId: idB,
      chargeId: null,
      amountPiastres: 500,
      method: "card",
      reference: null,
      cashboxId: null,
      requestKey,
    })
  })

  it("rejects a payment without a branch", () => {
    expect(
      paymentCreateSchema.safeParse({
        amountPiastres: 500,
        method: "card",
        requestKey,
      }).success,
    ).toBe(false)
  })

  it("rejects a zero-amount or blank-reason refund and extra fields", () => {
    expect(
      refundCreateSchema.safeParse({
        amountPiastres: 0,
        reason: "Synthetic",
        requestKey,
      }).success,
    ).toBe(false)
    expect(
      refundCreateSchema.safeParse({
        amountPiastres: 1,
        reason: "   ",
        requestKey,
      }).success,
    ).toBe(false)
    expect(
      refundCreateSchema.safeParse({
        amountPiastres: 1,
        reason: "Synthetic",
        requestKey,
        extra: true,
      }).success,
    ).toBe(false)
    expect(
      refundCreateSchema.parse({
        amountPiastres: 1,
        reason: "Synthetic",
        requestKey,
      }).cashboxId,
    ).toBeNull()
  })

  it("requires a request key and a reason for a void", () => {
    expect(
      voidCreateSchema.safeParse({ reason: "Synthetic", requestKey }).success,
    ).toBe(true)
    expect(voidCreateSchema.safeParse({ reason: "Synthetic" }).success).toBe(
      false,
    )
    expect(
      voidCreateSchema.safeParse({ reason: "Synthetic", requestKey: idA })
        .success,
    ).toBe(false)
  })

  it("canonicalizes an expense note and rejects an unknown category", () => {
    expect(
      expenseCreateSchema.parse({
        category: "transport",
        amountPiastres: 200,
        requestKey,
      }).note,
    ).toBeNull()
    expect(
      expenseCreateSchema.safeParse({
        category: "salary",
        amountPiastres: 200,
        requestKey,
      }).success,
    ).toBe(false)
  })

  it("bounds cashbox open and close money", () => {
    expect(
      cashboxOpenSchema.safeParse({ branchId: idB, openingPiastres: 0 })
        .success,
    ).toBe(true)
    expect(
      cashboxOpenSchema.safeParse({ branchId: idB, openingPiastres: -1 })
        .success,
    ).toBe(false)
    expect(
      cashboxCloseSchema.safeParse({ countedPiastres: 2147483647 }).success,
    ).toBe(true)
    expect(
      cashboxCloseSchema.safeParse({ countedPiastres: 2147483648 }).success,
    ).toBe(false)
  })
})

describe("output contracts", () => {
  it("parses a charge DTO and rejects a missing createdAt", () => {
    const charge = {
      id: idA,
      serviceId: idB,
      appointmentId: null,
      amountPiastres: 10000,
      discountPiastres: 1000,
      netPiastres: 9000,
      outstandingPiastres: 9000,
      voided: false,
      createdAt: instant,
    }
    expect(chargeDtoSchema.safeParse(charge).success).toBe(true)
    const withoutCreatedAt = { ...charge, createdAt: undefined }
    expect(chargeDtoSchema.safeParse(withoutCreatedAt).success).toBe(false)
    expect(
      chargeOutstandingPiastres({
        amountPiastres: 10000,
        discountPiastres: 1000,
        voided: false,
        linkedPaidPiastres: 2500,
      }),
    ).toBe(6500)
    expect(
      chargeOutstandingPiastres({
        amountPiastres: 10000,
        discountPiastres: 1000,
        voided: true,
        linkedPaidPiastres: 0,
      }),
    ).toBe(0)
  })

  it("parses a payment DTO and rejects a zero amount", () => {
    expect(paymentDtoSchema.safeParse(paymentDto).success).toBe(true)
    expect(
      paymentDtoSchema.safeParse({ ...paymentDto, amountPiastres: 0 }).success,
    ).toBe(false)
  })

  it("parses refund, void, and expense DTOs", () => {
    expect(
      refundDtoSchema.safeParse({
        id: idA,
        targetId: idB,
        amountPiastres: 1,
        reason: "Synthetic",
        cashboxId: null,
        createdAt: instant,
      }).success,
    ).toBe(true)
    expect(
      voidDtoSchema.safeParse({
        id: idA,
        targetId: idB,
        amountPiastres: 0,
        reason: "Synthetic",
        createdAt: instant,
      }).success,
    ).toBe(true)
    expect(
      expenseDtoSchema.safeParse({
        id: idA,
        cashboxId: idB,
        category: "other",
        amountPiastres: 1,
        note: null,
        createdAt: instant,
      }).success,
    ).toBe(true)
  })

  it("parses a ledger with a signed balance and a receipt", () => {
    expect(
      ledgerSchema.safeParse({
        balancePiastres: -300,
        charges: [],
        payments: [paymentDto],
        page: 1,
        pageSize: 20,
        chargeTotal: 0,
        paymentTotal: 100,
      }).success,
    ).toBe(true)
    expect(
      receiptSchema.safeParse({
        patientName: "Synthetic",
        serviceNameAr: null,
        payment: paymentDto,
      }).success,
    ).toBe(true)
  })

  it("parses a cashbox with a closed-state difference", () => {
    expect(
      cashboxSchema.safeParse({
        ...cashboxDto,
        closedBy: idB,
        closedAt: instant,
        countedPiastres: 13990,
        differencePiastres: -10,
      }).success,
    ).toBe(true)
  })

  it("requires exactly four non-cash rows in the fixed order", () => {
    const report = {
      date: "2026-01-07",
      branchId: idB,
      cashPaymentPiastres: 0,
      cashRefundPiastres: 0,
      expensePiastres: 0,
      netCashMovementPiastres: 0,
      openedCount: 0,
      closedCount: 0,
      closedDifferencePiastres: 0,
      nonCash: nonCashRows,
      drawers: [cashboxDto],
    }
    expect(dailyReportSchema.safeParse(report).success).toBe(true)
    expect(
      dailyReportSchema.safeParse({ ...report, nonCash: nonCashRows.slice(1) })
        .success,
    ).toBe(false)
    expect(
      dailyReportSchema.safeParse({
        ...report,
        nonCash: [
          { method: "cash", paymentPiastres: 0, refundPiastres: 0 },
          ...nonCashRows.slice(1),
        ],
      }).success,
    ).toBe(false)
  })

  it("bounds the patient query and list", () => {
    expect(billingPatientQuerySchema.safeParse({ q: "   " }).success).toBe(
      false,
    )
    expect(billingPatientQuerySchema.safeParse({ q: "أحمد" }).success).toBe(
      true,
    )
    expect(
      billingPatientListSchema.safeParse({
        data: [{ id: idA, fullName: "Synthetic" }],
        page: 1,
        pageSize: 20,
        total: 1,
      }).success,
    ).toBe(true)
  })
})
