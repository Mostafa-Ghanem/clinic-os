import { z } from "zod"
import {
  dateSchema,
  idSchema,
  instantSchema,
  MAX_MONEY_PIASTRES,
  moneySchema,
  pageQuerySchema,
} from "./base.ts"

const REQUEST_KEY_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const MIN_SAFE_SIGNED = BigInt(Number.MIN_SAFE_INTEGER)
const MAX_SAFE_SIGNED = BigInt(Number.MAX_SAFE_INTEGER)

export const PAYMENT_METHODS = [
  "cash",
  "card",
  "transfer",
  "wallet",
  "instapay",
] as const

export const NON_CASH_METHODS = [
  "card",
  "transfer",
  "wallet",
  "instapay",
] as const

export const EXPENSE_CATEGORIES = [
  "transport",
  "supplies",
  "utilities",
  "other",
] as const

export const paymentMethodSchema = z.enum(PAYMENT_METHODS)
export const expenseCategorySchema = z.enum(EXPENSE_CATEGORIES)

export const positiveMoneySchema = z.int().min(1).max(MAX_MONEY_PIASTRES)

// Signed aggregates (balances, differences, expected cash) may be negative.
export const signedAmountSchema = z.number().int().safe()

export const requestKeySchema = z.string().regex(REQUEST_KEY_PATTERN)

function trimmedText(min: number, max: number) {
  return z.string().trim().min(min).max(max)
}

export const chargeCreateSchema = z
  .strictObject({
    serviceId: idSchema,
    appointmentId: idSchema.nullish(),
    discountPiastres: moneySchema.nullish(),
    requestKey: requestKeySchema,
  })
  .transform((value) => ({
    serviceId: value.serviceId,
    appointmentId: value.appointmentId ?? null,
    discountPiastres: value.discountPiastres ?? 0,
    requestKey: value.requestKey,
  }))

export type ChargeCreate = z.output<typeof chargeCreateSchema>

const paymentFieldsSchema = z.strictObject({
  branchId: idSchema,
  chargeId: idSchema.nullish(),
  amountPiastres: positiveMoneySchema,
  method: paymentMethodSchema,
  reference: trimmedText(1, 120).nullish(),
  cashboxId: idSchema.nullish(),
  requestKey: requestKeySchema,
})

export const paymentCreateSchema = paymentFieldsSchema
  .superRefine((value, context) => {
    const hasCashbox = value.cashboxId !== undefined && value.cashboxId !== null
    if (value.method === "cash" && !hasCashbox) {
      context.addIssue({
        code: "custom",
        message: "cash payments require a cashbox",
        path: ["cashboxId"],
      })
    }
    if (value.method !== "cash" && hasCashbox) {
      context.addIssue({
        code: "custom",
        message: "only cash payments may name a cashbox",
        path: ["cashboxId"],
      })
    }
  })
  .transform((value) => ({
    branchId: value.branchId,
    chargeId: value.chargeId ?? null,
    amountPiastres: value.amountPiastres,
    method: value.method,
    reference: value.reference ?? null,
    cashboxId: value.cashboxId ?? null,
    requestKey: value.requestKey,
  }))

export type PaymentCreate = z.output<typeof paymentCreateSchema>

export const refundCreateSchema = z
  .strictObject({
    amountPiastres: positiveMoneySchema,
    reason: trimmedText(1, 300),
    cashboxId: idSchema.nullish(),
    requestKey: requestKeySchema,
  })
  .transform((value) => ({
    amountPiastres: value.amountPiastres,
    reason: value.reason,
    cashboxId: value.cashboxId ?? null,
    requestKey: value.requestKey,
  }))

export const voidCreateSchema = z.strictObject({
  reason: trimmedText(1, 300),
  requestKey: requestKeySchema,
})

export const expenseCreateSchema = z
  .strictObject({
    category: expenseCategorySchema,
    amountPiastres: positiveMoneySchema,
    note: trimmedText(1, 300).nullish(),
    requestKey: requestKeySchema,
  })
  .transform((value) => ({
    category: value.category,
    amountPiastres: value.amountPiastres,
    note: value.note ?? null,
    requestKey: value.requestKey,
  }))

export const cashboxOpenSchema = z.strictObject({
  branchId: idSchema,
  openingPiastres: moneySchema,
})

export const cashboxCloseSchema = z.strictObject({
  countedPiastres: moneySchema,
})

export const chargeDtoSchema = z.strictObject({
  id: idSchema,
  serviceId: idSchema,
  appointmentId: idSchema.nullable(),
  amountPiastres: moneySchema,
  discountPiastres: moneySchema,
  netPiastres: moneySchema,
  outstandingPiastres: moneySchema,
  voided: z.boolean(),
  createdAt: instantSchema,
})

export function chargeOutstandingPiastres(input: {
  readonly amountPiastres: number
  readonly discountPiastres: number
  readonly voided: boolean
  readonly linkedPaidPiastres: number
}): number {
  if (input.voided) {
    return 0
  }
  const remaining =
    input.amountPiastres - input.discountPiastres - input.linkedPaidPiastres
  return Math.max(remaining, 0)
}

export type ChargeDto = z.infer<typeof chargeDtoSchema>

export const paymentDtoSchema = z.strictObject({
  id: idSchema,
  branchId: idSchema,
  chargeId: idSchema.nullable(),
  amountPiastres: positiveMoneySchema,
  method: paymentMethodSchema,
  cashboxId: idSchema.nullable(),
  reference: z.string().nullable(),
  receiptNo: z.string(),
  receivedBy: idSchema.nullable(),
  refundedPiastres: moneySchema,
  createdAt: instantSchema,
})

export type PaymentDto = z.infer<typeof paymentDtoSchema>

export const refundDtoSchema = z.strictObject({
  id: idSchema,
  targetId: idSchema,
  amountPiastres: positiveMoneySchema,
  reason: z.string(),
  cashboxId: idSchema.nullable(),
  createdAt: instantSchema,
})

export const voidDtoSchema = z.strictObject({
  id: idSchema,
  targetId: idSchema,
  amountPiastres: moneySchema,
  reason: z.string(),
  createdAt: instantSchema,
})

export const ledgerSchema = z.strictObject({
  balancePiastres: signedAmountSchema,
  charges: z.array(chargeDtoSchema),
  payments: z.array(paymentDtoSchema),
  page: z.int().min(1),
  pageSize: z.int().min(1).max(100),
  chargeTotal: moneySchema,
  paymentTotal: moneySchema,
})

export type Ledger = z.infer<typeof ledgerSchema>

export const receiptSchema = z.strictObject({
  patientName: z.string(),
  serviceNameAr: z.string().nullable(),
  payment: paymentDtoSchema,
})

export type Receipt = z.infer<typeof receiptSchema>

export const cashboxSchema = z.strictObject({
  id: idSchema,
  branchId: idSchema,
  userId: idSchema,
  closedBy: idSchema.nullable(),
  openedAt: instantSchema,
  closedAt: instantSchema.nullable(),
  openingPiastres: moneySchema,
  expectedPiastres: signedAmountSchema,
  countedPiastres: moneySchema.nullable(),
  differencePiastres: signedAmountSchema.nullable(),
})

export type Cashbox = z.infer<typeof cashboxSchema>

function nonCashRowSchema<M extends (typeof NON_CASH_METHODS)[number]>(
  method: M,
) {
  return z.strictObject({
    method: z.literal(method),
    paymentPiastres: moneySchema,
    refundPiastres: moneySchema,
  })
}

export const dailyReportSchema = z.strictObject({
  date: dateSchema,
  branchId: idSchema,
  cashPaymentPiastres: moneySchema,
  cashRefundPiastres: moneySchema,
  expensePiastres: moneySchema,
  netCashMovementPiastres: signedAmountSchema,
  openedCount: z.int().min(0),
  closedCount: z.int().min(0),
  closedDifferencePiastres: signedAmountSchema,
  nonCash: z.tuple([
    nonCashRowSchema("card"),
    nonCashRowSchema("transfer"),
    nonCashRowSchema("wallet"),
    nonCashRowSchema("instapay"),
  ]),
  drawers: z.array(cashboxSchema),
})

export type DailyReport = z.infer<typeof dailyReportSchema>

export const expenseDtoSchema = z.strictObject({
  id: idSchema,
  cashboxId: idSchema,
  category: expenseCategorySchema,
  amountPiastres: positiveMoneySchema,
  note: z.string().nullable(),
  createdAt: instantSchema,
})

export type ExpenseDto = z.infer<typeof expenseDtoSchema>

export const billingPatientQuerySchema = pageQuerySchema.extend({
  q: trimmedText(1, 160),
})

export const billingPatientListSchema = z.strictObject({
  data: z.array(z.strictObject({ id: idSchema, fullName: z.string() })),
  page: z.int().min(1),
  pageSize: z.int().min(1).max(100),
  total: z.int().min(0),
})

export type BillingPatientList = z.infer<typeof billingPatientListSchema>

export function bigintToSafeSigned(value: bigint): number {
  if (value < MIN_SAFE_SIGNED || value > MAX_SAFE_SIGNED) {
    throw new RangeError("Amount is outside the safe integer range")
  }
  return Number(value)
}

export type BalanceInputs = {
  readonly chargesPiastres: number
  readonly discountPiastres: number
  readonly voidedPiastres: number
  readonly paymentsPiastres: number
  readonly refundedPiastres: number
}

// Owed balance: charges less discounts and voided charges, less payments
// (applied or unapplied), plus refunds returned to the patient.
export function correctedBalance(inputs: BalanceInputs): number {
  const total =
    BigInt(inputs.chargesPiastres) -
    BigInt(inputs.discountPiastres) -
    BigInt(inputs.voidedPiastres) -
    BigInt(inputs.paymentsPiastres) +
    BigInt(inputs.refundedPiastres)
  return bigintToSafeSigned(total)
}

export type ExpectedCashInputs = {
  readonly openingPiastres: number
  readonly cashPaymentPiastres: number
  readonly cashRefundPiastres: number
  readonly expensePiastres: number
}

export function expectedCash(inputs: ExpectedCashInputs): number {
  const total =
    BigInt(inputs.openingPiastres) +
    BigInt(inputs.cashPaymentPiastres) -
    BigInt(inputs.cashRefundPiastres) -
    BigInt(inputs.expensePiastres)
  return bigintToSafeSigned(total)
}

export function cashDifference(
  countedPiastres: number,
  expectedPiastres: number,
): number {
  return bigintToSafeSigned(BigInt(countedPiastres) - BigInt(expectedPiastres))
}
