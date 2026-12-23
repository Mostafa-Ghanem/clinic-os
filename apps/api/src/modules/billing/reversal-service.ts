import type { Id } from "@clinic-os/shared/base"
import type {
  refundCreateSchema,
  voidCreateSchema,
} from "@clinic-os/shared/billing"
import { hasPermission } from "@clinic-os/shared/permissions"
import type { z } from "zod"
import { AppError } from "../../lib/http.ts"
import type { TenantContext } from "../../lib/tenancy.ts"
import { lockPatient } from "./repo.ts"
import {
  findChargeForVoid,
  findPaymentForReversal,
  findRefundByRequestKey,
  findVoidByRequestKey,
  insertRefund,
  insertReversalAudit,
  insertVoid,
  lockCashboxForRefund,
  type RefundRow,
  type VoidRow,
} from "./reversal-repo.ts"

export type RefundCreateInput = z.output<typeof refundCreateSchema>
export type VoidCreateInput = z.output<typeof voidCreateSchema>

export interface RefundDto {
  readonly id: Id
  readonly targetId: Id
  readonly amountPiastres: number
  readonly reason: string
  readonly cashboxId: Id | null
  readonly createdAt: string
}

export interface VoidDto {
  readonly id: Id
  readonly targetId: Id
  readonly amountPiastres: number
  readonly reason: string
  readonly createdAt: string
}

export interface ReversalServiceDeps {
  readonly clock: () => Date
  readonly newId: () => Id
}

const REVERSAL_CONSTRAINTS = new Set([
  "payment_refunds_clinic_id_created_by_request_key_key",
  "charge_voids_clinic_id_created_by_request_key_key",
  "charge_voids_clinic_id_charge_id_key",
])

export function mapReversalDbError(error: unknown): unknown {
  const seen = new Set<unknown>()
  let current: unknown = error
  while (
    typeof current === "object" &&
    current !== null &&
    !seen.has(current)
  ) {
    seen.add(current)
    const record = current as {
      code?: unknown
      constraint?: unknown
      constraint_name?: unknown
      cause?: unknown
    }
    const constraint = record.constraint ?? record.constraint_name
    if (
      record.code === "23505" &&
      typeof constraint === "string" &&
      REVERSAL_CONSTRAINTS.has(constraint)
    ) {
      return new AppError("CONFLICT")
    }
    current = record.cause
  }
  return error
}

function assertReversalRole(scope: TenantContext): void {
  if (
    !hasPermission(scope.role, "billing:write") ||
    (scope.role !== "owner" && scope.role !== "accountant")
  ) {
    throw new AppError("FORBIDDEN")
  }
}

function toRefundDto(row: RefundRow): RefundDto {
  return {
    id: row.id,
    targetId: row.paymentId,
    amountPiastres: row.amountPiastres,
    reason: row.reason,
    cashboxId: row.cashboxId,
    createdAt: row.createdAt,
  }
}

function toVoidDto(row: VoidRow): VoidDto {
  return {
    id: row.id,
    targetId: row.chargeId,
    amountPiastres: row.amountPiastres,
    reason: row.reason,
    createdAt: row.createdAt,
  }
}

function sameRefund(
  prior: RefundRow,
  patientId: Id,
  paymentId: Id,
  input: RefundCreateInput,
): boolean {
  return (
    prior.patientId === patientId &&
    prior.paymentId === paymentId &&
    prior.amountPiastres === input.amountPiastres &&
    prior.reason === input.reason &&
    prior.cashboxId === input.cashboxId
  )
}

function sameVoid(
  prior: VoidRow,
  patientId: Id,
  chargeId: Id,
  input: VoidCreateInput,
): boolean {
  return (
    prior.patientId === patientId &&
    prior.chargeId === chargeId &&
    prior.reason === input.reason
  )
}

export function createReversalService(deps: ReversalServiceDeps) {
  return {
    async createRefund(
      scope: TenantContext,
      patientId: Id,
      paymentId: Id,
      input: RefundCreateInput,
    ): Promise<{ readonly data: RefundDto; readonly created: boolean }> {
      assertReversalRole(scope)
      const patient = await lockPatient(scope, patientId)
      if (patient === undefined) {
        throw new AppError("NOT_FOUND")
      }

      const prior = await findRefundByRequestKey(
        scope,
        scope.userId,
        input.requestKey,
      )
      if (prior !== undefined) {
        if (!sameRefund(prior, patientId, paymentId, input)) {
          throw new AppError("CONFLICT")
        }
        return { data: toRefundDto(prior), created: false }
      }

      const payment = await findPaymentForReversal(scope, patientId, paymentId)
      if (payment === undefined) {
        throw new AppError("NOT_FOUND")
      }

      if (payment.method === "cash" && input.cashboxId === null) {
        throw new AppError("VALIDATION_ERROR", [
          { path: "body.cashboxId", code: "required" },
        ])
      }
      if (payment.method !== "cash" && input.cashboxId !== null) {
        throw new AppError("VALIDATION_ERROR", [
          { path: "body.cashboxId", code: "forbidden" },
        ])
      }

      const remaining = payment.amountPiastres - payment.refundedPiastres
      if (input.amountPiastres > remaining) {
        throw new AppError("CONFLICT")
      }

      let cashboxId: Id | null = null
      if (payment.method === "cash" && input.cashboxId !== null) {
        const box = await lockCashboxForRefund(scope, input.cashboxId)
        if (box === undefined) {
          throw new AppError("NOT_FOUND")
        }
        if (box.userId !== scope.userId) {
          throw new AppError("FORBIDDEN")
        }
        if (box.closedAt !== null) {
          throw new AppError("CONFLICT")
        }
        if (box.branchId !== payment.branchId) {
          throw new AppError("CONFLICT")
        }
        if (input.amountPiastres > box.expectedPiastres) {
          throw new AppError("CONFLICT")
        }
        cashboxId = box.id
      }

      const createdAt = deps.clock().toISOString()
      const id = deps.newId()
      const row = await insertRefund(scope, {
        id,
        patientId,
        paymentId,
        cashboxId,
        amountPiastres: input.amountPiastres,
        reason: input.reason,
        createdBy: scope.userId,
        requestKey: input.requestKey,
        createdAt,
      })
      await insertReversalAudit(scope, {
        id: deps.newId(),
        entity: "payment_refund",
        entityId: id,
        amountPiastres: input.amountPiastres,
        targetId: paymentId,
        createdAt,
      })
      return { data: toRefundDto(row), created: true }
    },

    async createVoid(
      scope: TenantContext,
      patientId: Id,
      chargeId: Id,
      input: VoidCreateInput,
    ): Promise<{ readonly data: VoidDto; readonly created: boolean }> {
      assertReversalRole(scope)
      const patient = await lockPatient(scope, patientId)
      if (patient === undefined) {
        throw new AppError("NOT_FOUND")
      }

      const prior = await findVoidByRequestKey(
        scope,
        scope.userId,
        input.requestKey,
      )
      if (prior !== undefined) {
        if (!sameVoid(prior, patientId, chargeId, input)) {
          throw new AppError("CONFLICT")
        }
        return { data: toVoidDto(prior), created: false }
      }

      const charge = await findChargeForVoid(scope, patientId, chargeId)
      if (charge === undefined) {
        throw new AppError("NOT_FOUND")
      }
      if (charge.voided || charge.netLinkedPaidPiastres !== 0) {
        throw new AppError("CONFLICT")
      }

      const amountPiastres = charge.amountPiastres - charge.discountPiastres
      const createdAt = deps.clock().toISOString()
      const id = deps.newId()
      const row = await insertVoid(scope, {
        id,
        patientId,
        chargeId,
        amountPiastres,
        reason: input.reason,
        createdBy: scope.userId,
        requestKey: input.requestKey,
        createdAt,
      })
      await insertReversalAudit(scope, {
        id: deps.newId(),
        entity: "charge_void",
        entityId: id,
        amountPiastres,
        targetId: chargeId,
        createdAt,
      })
      return { data: toVoidDto(row), created: true }
    },
  }
}
