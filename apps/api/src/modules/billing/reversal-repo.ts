import { auditLog } from "@clinic-os/db/schema/audit"
import {
  cashboxSessions,
  charges,
  expenses,
  type PaymentMethod,
  payments,
} from "@clinic-os/db/schema/billing"
import {
  chargeVoids,
  paymentRefunds,
} from "@clinic-os/db/schema/billing-reversals"
import type { Id, Instant } from "@clinic-os/shared/base"
import { bigintToSafeSigned, expectedCash } from "@clinic-os/shared/billing"
import { and, eq, sql } from "drizzle-orm"
import type { TenantContext } from "../../lib/tenancy.ts"

function toMoney(value: unknown): number {
  return bigintToSafeSigned(BigInt(String(value)))
}

export interface RefundRow {
  readonly id: Id
  readonly patientId: Id
  readonly paymentId: Id
  readonly cashboxId: Id | null
  readonly amountPiastres: number
  readonly reason: string
  readonly createdBy: Id
  readonly createdAt: Instant
}

export interface VoidRow {
  readonly id: Id
  readonly patientId: Id
  readonly chargeId: Id
  readonly amountPiastres: number
  readonly reason: string
  readonly createdBy: Id
  readonly createdAt: Instant
}

export interface PaymentForReversal {
  readonly id: Id
  readonly patientId: Id
  readonly branchId: Id
  readonly method: PaymentMethod
  readonly amountPiastres: number
  readonly cashboxId: Id | null
  readonly refundedPiastres: number
}

export interface ChargeForVoid {
  readonly id: Id
  readonly patientId: Id
  readonly amountPiastres: number
  readonly discountPiastres: number
  readonly voided: boolean
  readonly netLinkedPaidPiastres: number
}

export interface CashboxForRefund {
  readonly id: Id
  readonly branchId: Id
  readonly userId: Id
  readonly closedAt: Instant | null
  readonly expectedPiastres: number
}

function toUtcInstant(value: string): Instant {
  const normalized = value.replace(" ", "T").replace(/([+-][0-9]{2})$/, "$1:00")
  const parsed = new Date(normalized)
  if (Number.isNaN(parsed.getTime())) {
    throw new Error("Invalid database timestamp")
  }
  return parsed.toISOString()
}

export async function findRefundByRequestKey(
  scope: TenantContext,
  createdBy: Id,
  requestKey: Id,
): Promise<RefundRow | undefined> {
  const [row] = await scope.orm
    .select({
      id: paymentRefunds.id,
      patientId: paymentRefunds.patientId,
      paymentId: paymentRefunds.paymentId,
      cashboxId: paymentRefunds.cashboxSessionId,
      amountPiastres: paymentRefunds.amountPiastres,
      reason: paymentRefunds.reason,
      createdBy: paymentRefunds.createdBy,
      createdAt: paymentRefunds.createdAt,
    })
    .from(paymentRefunds)
    .where(
      and(
        eq(paymentRefunds.clinicId, scope.clinicId),
        eq(paymentRefunds.createdBy, createdBy),
        eq(paymentRefunds.requestKey, requestKey),
      ),
    )
    .limit(1)

  return row === undefined
    ? undefined
    : {
        ...row,
        cashboxId: row.cashboxId ?? null,
        createdAt: toUtcInstant(row.createdAt),
      }
}

export async function findPaymentForReversal(
  scope: TenantContext,
  patientId: Id,
  paymentId: Id,
): Promise<PaymentForReversal | undefined> {
  const [row] = await scope.orm
    .select({
      id: payments.id,
      patientId: payments.patientId,
      branchId: payments.branchId,
      method: payments.method,
      amountPiastres: payments.amountPiastres,
      cashboxId: payments.cashboxSessionId,
    })
    .from(payments)
    .where(
      and(
        eq(payments.clinicId, scope.clinicId),
        eq(payments.patientId, patientId),
        eq(payments.id, paymentId),
      ),
    )
    .limit(1)
  if (row === undefined) {
    return undefined
  }

  const [refundedRow] = await scope.orm
    .select({
      total: sql<string>`COALESCE(SUM(${paymentRefunds.amountPiastres}), 0)::text`,
    })
    .from(paymentRefunds)
    .where(
      and(
        eq(paymentRefunds.clinicId, scope.clinicId),
        eq(paymentRefunds.paymentId, paymentId),
      ),
    )

  return {
    ...row,
    cashboxId: row.cashboxId ?? null,
    refundedPiastres: toMoney(refundedRow?.total ?? "0"),
  }
}

export async function lockCashboxForRefund(
  scope: TenantContext,
  cashboxId: Id,
): Promise<CashboxForRefund | undefined> {
  const [box] = await scope.orm
    .select({
      id: cashboxSessions.id,
      branchId: cashboxSessions.branchId,
      userId: cashboxSessions.userId,
      openingPiastres: cashboxSessions.openingPiastres,
      closedAt: cashboxSessions.closedAt,
    })
    .from(cashboxSessions)
    .where(
      and(
        eq(cashboxSessions.clinicId, scope.clinicId),
        eq(cashboxSessions.id, cashboxId),
      ),
    )
    .limit(1)
    .for("update")

  if (box === undefined) {
    return undefined
  }

  const [cashIn] = await scope.orm
    .select({
      total: sql<string>`COALESCE(SUM(${payments.amountPiastres}), 0)::text`,
    })
    .from(payments)
    .where(
      and(
        eq(payments.clinicId, scope.clinicId),
        eq(payments.cashboxSessionId, cashboxId),
        eq(payments.method, "cash"),
      ),
    )

  const [cashOut] = await scope.orm
    .select({
      total: sql<string>`COALESCE(SUM(${paymentRefunds.amountPiastres}), 0)::text`,
    })
    .from(paymentRefunds)
    .where(
      and(
        eq(paymentRefunds.clinicId, scope.clinicId),
        eq(paymentRefunds.cashboxSessionId, cashboxId),
      ),
    )

  const [expOut] = await scope.orm
    .select({
      total: sql<string>`COALESCE(SUM(${expenses.amountPiastres}), 0)::text`,
    })
    .from(expenses)
    .where(
      and(
        eq(expenses.clinicId, scope.clinicId),
        eq(expenses.cashboxSessionId, cashboxId),
      ),
    )

  return {
    id: box.id,
    branchId: box.branchId,
    userId: box.userId,
    closedAt: box.closedAt === null ? null : toUtcInstant(box.closedAt),
    expectedPiastres: expectedCash({
      openingPiastres: box.openingPiastres,
      cashPaymentPiastres: toMoney(cashIn?.total ?? "0"),
      cashRefundPiastres: toMoney(cashOut?.total ?? "0"),
      expensePiastres: toMoney(expOut?.total ?? "0"),
    }),
  }
}

export async function insertRefund(
  scope: TenantContext,
  row: {
    readonly id: Id
    readonly patientId: Id
    readonly paymentId: Id
    readonly cashboxId: Id | null
    readonly amountPiastres: number
    readonly reason: string
    readonly createdBy: Id
    readonly requestKey: Id
    readonly createdAt: Instant
  },
): Promise<RefundRow> {
  await scope.orm.insert(paymentRefunds).values({
    id: row.id,
    clinicId: scope.clinicId,
    patientId: row.patientId,
    paymentId: row.paymentId,
    cashboxSessionId: row.cashboxId,
    amountPiastres: row.amountPiastres,
    reason: row.reason,
    createdBy: row.createdBy,
    requestKey: row.requestKey,
    createdAt: row.createdAt,
  })
  return row
}

export async function findVoidByRequestKey(
  scope: TenantContext,
  createdBy: Id,
  requestKey: Id,
): Promise<VoidRow | undefined> {
  const [row] = await scope.orm
    .select({
      id: chargeVoids.id,
      patientId: chargeVoids.patientId,
      chargeId: chargeVoids.chargeId,
      amountPiastres: chargeVoids.amountPiastres,
      reason: chargeVoids.reason,
      createdBy: chargeVoids.createdBy,
      createdAt: chargeVoids.createdAt,
    })
    .from(chargeVoids)
    .where(
      and(
        eq(chargeVoids.clinicId, scope.clinicId),
        eq(chargeVoids.createdBy, createdBy),
        eq(chargeVoids.requestKey, requestKey),
      ),
    )
    .limit(1)

  return row === undefined
    ? undefined
    : { ...row, createdAt: toUtcInstant(row.createdAt) }
}

export async function findChargeForVoid(
  scope: TenantContext,
  patientId: Id,
  chargeId: Id,
): Promise<ChargeForVoid | undefined> {
  const [row] = await scope.orm
    .select({
      id: charges.id,
      patientId: charges.patientId,
      amountPiastres: charges.amountPiastres,
      discountPiastres: charges.discountPiastres,
    })
    .from(charges)
    .where(
      and(
        eq(charges.clinicId, scope.clinicId),
        eq(charges.patientId, patientId),
        eq(charges.id, chargeId),
      ),
    )
    .limit(1)
  if (row === undefined) {
    return undefined
  }

  const [existingVoid] = await scope.orm
    .select({ id: chargeVoids.id })
    .from(chargeVoids)
    .where(
      and(
        eq(chargeVoids.clinicId, scope.clinicId),
        eq(chargeVoids.chargeId, chargeId),
      ),
    )
    .limit(1)

  const [paidRow] = await scope.orm
    .select({
      total: sql<string>`COALESCE(SUM(${payments.amountPiastres}), 0)::text`,
    })
    .from(payments)
    .where(
      and(
        eq(payments.clinicId, scope.clinicId),
        eq(payments.chargeId, chargeId),
      ),
    )

  const [refundedRow] = await scope.orm
    .select({
      total: sql<string>`COALESCE(SUM(${paymentRefunds.amountPiastres}), 0)::text`,
    })
    .from(paymentRefunds)
    .innerJoin(
      payments,
      and(
        eq(payments.clinicId, paymentRefunds.clinicId),
        eq(payments.id, paymentRefunds.paymentId),
      ),
    )
    .where(
      and(
        eq(paymentRefunds.clinicId, scope.clinicId),
        eq(payments.chargeId, chargeId),
      ),
    )

  return {
    ...row,
    voided: existingVoid !== undefined,
    netLinkedPaidPiastres: toMoney(
      BigInt(paidRow?.total ?? "0") - BigInt(refundedRow?.total ?? "0"),
    ),
  }
}

export async function insertVoid(
  scope: TenantContext,
  row: {
    readonly id: Id
    readonly patientId: Id
    readonly chargeId: Id
    readonly amountPiastres: number
    readonly reason: string
    readonly createdBy: Id
    readonly requestKey: Id
    readonly createdAt: Instant
  },
): Promise<VoidRow> {
  await scope.orm.insert(chargeVoids).values({
    id: row.id,
    clinicId: scope.clinicId,
    patientId: row.patientId,
    chargeId: row.chargeId,
    amountPiastres: row.amountPiastres,
    reason: row.reason,
    createdBy: row.createdBy,
    requestKey: row.requestKey,
    createdAt: row.createdAt,
  })
  return row
}

export async function insertReversalAudit(
  scope: TenantContext,
  row: {
    readonly id: Id
    readonly entity: "payment_refund" | "charge_void"
    readonly entityId: Id
    readonly amountPiastres: number
    readonly targetId: Id
    readonly createdAt: Instant
  },
): Promise<void> {
  await scope.orm.insert(auditLog).values({
    id: row.id,
    clinicId: scope.clinicId,
    actorId: scope.userId,
    entity: row.entity,
    entityId: row.entityId,
    action: "create",
    diffJson: {
      amountPiastres: row.amountPiastres,
      targetId: row.targetId,
    },
    createdAt: row.createdAt,
  })
}
