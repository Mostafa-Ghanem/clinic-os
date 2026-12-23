import type { Id } from "@clinic-os/shared/base"
import {
  type BillingPatientList,
  type ChargeCreate,
  type ChargeDto,
  chargeOutstandingPiastres,
  correctedBalance,
  type Ledger,
  type PaymentCreate,
  type PaymentDto,
  type Receipt,
} from "@clinic-os/shared/billing"
import { normalizePatientName } from "@clinic-os/shared/patients"
import { AppError } from "../../lib/http.ts"
import type { TenantContext } from "../../lib/tenancy.ts"
import type { ChargeRow, PaymentRow } from "./repo.ts"
import * as repo from "./repo.ts"

export { findChargeByRequestKey, findPaymentByRequestKey } from "./repo.ts"

export type BillingRepo = typeof repo

export interface BillingServiceDeps {
  readonly clock: () => Date
  readonly newId: () => Id
  readonly receiptNumber: () => string
  readonly repo?: Partial<BillingRepo> | undefined
}

export interface BillingPageInput {
  readonly page: number
  readonly pageSize: number
}

export interface BillingPatientQuery {
  readonly q: string
  readonly page: number
  readonly pageSize: number
}

export interface BillingService {
  listLedger(
    scope: TenantContext,
    patientId: Id,
    page: BillingPageInput,
  ): Promise<Ledger>
  createCharge(
    scope: TenantContext,
    patientId: Id,
    input: ChargeCreate,
  ): Promise<ChargeDto>
  createPayment(
    scope: TenantContext,
    patientId: Id,
    input: PaymentCreate,
  ): Promise<PaymentDto>
  getReceipt(
    scope: TenantContext,
    patientId: Id,
    paymentId: Id,
  ): Promise<Receipt>
  searchPatients(
    scope: TenantContext,
    query: BillingPatientQuery,
  ): Promise<BillingPatientList>
}

// Map unique violations on the request-key constraints to 409. Call this after
// the transaction has rolled back, never inside it.
export function mapBillingDbError(error: unknown): unknown {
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
      (constraint === "charges_clinic_id_created_by_request_key_key" ||
        constraint === "payments_clinic_id_received_by_request_key_key")
    ) {
      return new AppError("CONFLICT")
    }
    current = record.cause
  }
  return error
}

function sameCharge(
  prior: ChargeRow,
  input: ChargeCreate,
  patientId: Id,
): boolean {
  return (
    prior.patientId === patientId &&
    prior.serviceId === input.serviceId &&
    prior.appointmentId === input.appointmentId &&
    prior.discountPiastres === input.discountPiastres
  )
}

function samePayment(
  prior: PaymentRow,
  input: PaymentCreate,
  patientId: Id,
): boolean {
  return (
    prior.patientId === patientId &&
    prior.branchId === input.branchId &&
    prior.chargeId === input.chargeId &&
    prior.cashboxId === input.cashboxId &&
    prior.amountPiastres === input.amountPiastres &&
    prior.method === input.method &&
    prior.reference === input.reference
  )
}

function chargeDto(row: ChargeRow): ChargeDto {
  return {
    id: row.id,
    serviceId: row.serviceId,
    appointmentId: row.appointmentId,
    amountPiastres: row.amountPiastres,
    discountPiastres: row.discountPiastres,
    netPiastres: row.amountPiastres - row.discountPiastres,
    outstandingPiastres: chargeOutstandingPiastres(row),
    voided: row.voided,
    createdAt: row.createdAt,
  }
}

function paymentDto(row: PaymentRow): PaymentDto {
  return {
    id: row.id,
    branchId: row.branchId,
    chargeId: row.chargeId,
    amountPiastres: row.amountPiastres,
    method: row.method,
    cashboxId: row.cashboxId,
    reference: row.reference,
    receiptNo: row.receiptNo,
    receivedBy: row.receivedBy,
    refundedPiastres: row.refundedPiastres,
    createdAt: row.createdAt,
  }
}

export function createBillingService(deps: BillingServiceDeps): BillingService {
  const r: BillingRepo = { ...repo, ...deps.repo }
  const now = () => deps.clock().toISOString()

  return {
    async listLedger(scope, patientId, page) {
      const aggregates = await r.ledgerAggregates(scope, patientId)
      if (!aggregates.patientExists) throw new AppError("NOT_FOUND")
      const offset = (page.page - 1) * page.pageSize
      const chargeRows = await r.chargePage(
        scope,
        patientId,
        page.pageSize,
        offset,
      )
      const paymentRows = await r.paymentPage(
        scope,
        patientId,
        page.pageSize,
        offset,
      )
      return {
        balancePiastres: correctedBalance({
          chargesPiastres: aggregates.chargesPiastres,
          discountPiastres: aggregates.discountPiastres,
          voidedPiastres: aggregates.voidedPiastres,
          paymentsPiastres: aggregates.paymentsPiastres,
          refundedPiastres: aggregates.refundedPiastres,
        }),
        charges: chargeRows.map(chargeDto),
        payments: paymentRows.map(paymentDto),
        page: page.page,
        pageSize: page.pageSize,
        chargeTotal:
          aggregates.chargesPiastres -
          aggregates.discountPiastres -
          aggregates.voidedPiastres,
        paymentTotal: aggregates.paymentsPiastres - aggregates.refundedPiastres,
      }
    },

    async createCharge(scope, patientId, input) {
      const patient = await r.lockPatient(scope, patientId)
      if (patient === undefined) throw new AppError("NOT_FOUND")

      const prior = await r.findChargeByRequestKey(
        scope,
        scope.userId,
        input.requestKey,
      )
      if (prior !== undefined) {
        if (!sameCharge(prior, input, patientId)) throw new AppError("CONFLICT")
        return chargeDto(prior)
      }

      const service = await r.findActiveService(scope, input.serviceId)
      if (service === undefined) throw new AppError("NOT_FOUND")
      if (input.discountPiastres > service.pricePiastres) {
        throw new AppError("VALIDATION_ERROR", [
          { path: "body.discountPiastres", code: "too_large" },
        ])
      }

      if (input.appointmentId !== null) {
        const appointment = await r.findActiveAppointment(
          scope,
          input.appointmentId,
        )
        if (appointment === undefined) throw new AppError("NOT_FOUND")
        if (
          appointment.patientId !== patientId ||
          appointment.serviceId !== input.serviceId
        ) {
          throw new AppError("VALIDATION_ERROR", [
            { path: "body.appointmentId", code: "mismatch" },
          ])
        }
        const duplicate = await r.findUnvoidedChargeForPair(
          scope,
          input.appointmentId,
          input.serviceId,
        )
        if (duplicate !== undefined) throw new AppError("CONFLICT")
      }

      const createdAt = now()
      const id = deps.newId()
      await r.insertCharge(scope, {
        id,
        patientId,
        serviceId: input.serviceId,
        appointmentId: input.appointmentId,
        amountPiastres: service.pricePiastres,
        discountPiastres: input.discountPiastres,
        requestKey: input.requestKey,
        createdBy: scope.userId,
        createdAt,
      })
      await r.insertAudit(scope, {
        id: deps.newId(),
        entity: "charge",
        entityId: id,
        action: "create",
        diffJson: {
          amountPiastres: service.pricePiastres,
          discountPiastres: input.discountPiastres,
        },
        createdAt,
      })
      return chargeDto({
        id,
        patientId,
        serviceId: input.serviceId,
        appointmentId: input.appointmentId,
        amountPiastres: service.pricePiastres,
        discountPiastres: input.discountPiastres,
        linkedPaidPiastres: 0,
        createdAt,
        voided: false,
      })
    },

    async createPayment(scope, patientId, input) {
      const patient = await r.lockPatient(scope, patientId)
      if (patient === undefined) throw new AppError("NOT_FOUND")

      const prior = await r.findPaymentByRequestKey(
        scope,
        scope.userId,
        input.requestKey,
      )
      if (prior !== undefined) {
        if (!samePayment(prior, input, patientId))
          throw new AppError("CONFLICT")
        return paymentDto(prior)
      }

      let cashboxId: Id | null = null
      if (input.method === "cash") {
        if (input.cashboxId === null) throw new AppError("VALIDATION_ERROR")
        const box = await r.lockCashbox(scope, input.cashboxId)
        if (box === undefined) throw new AppError("NOT_FOUND")
        if (box.userId !== scope.userId) throw new AppError("FORBIDDEN")
        if (box.closedAt !== null) throw new AppError("CONFLICT")
        if (box.branchId !== input.branchId) {
          throw new AppError("VALIDATION_ERROR", [
            { path: "body.branchId", code: "mismatch" },
          ])
        }
        cashboxId = box.id
      } else if (!(await r.findLiveBranch(scope, input.branchId))) {
        throw new AppError("NOT_FOUND")
      }

      if (input.chargeId !== null) {
        const charge = await r.findCharge(scope, input.chargeId)
        if (charge === undefined || charge.patientId !== patientId)
          throw new AppError("NOT_FOUND")
        if (charge.voided) throw new AppError("CONFLICT")
        if (charge.appointmentId !== null) {
          const appointment = await r.findActiveAppointment(
            scope,
            charge.appointmentId,
          )
          if (
            appointment !== undefined &&
            appointment.branchId !== input.branchId
          ) {
            throw new AppError("VALIDATION_ERROR", [
              { path: "body.branchId", code: "mismatch" },
            ])
          }
        }
        const outstanding = chargeOutstandingPiastres({
          ...charge,
          linkedPaidPiastres: await r.linkedPaidPiastres(scope, charge.id),
        })
        if (input.amountPiastres > outstanding)
          throw new AppError("CONFLICT", [
            { path: "body.amountPiastres", code: "exceeds_outstanding" },
          ])
      }

      const MAX_RECEIPT_ATTEMPTS = 5
      const createdAt = now()
      const id = deps.newId()
      let receiptNo = ""
      let inserted = false
      for (let attempt = 0; attempt < MAX_RECEIPT_ATTEMPTS; attempt += 1) {
        receiptNo = deps.receiptNumber()
        inserted = await r.insertPayment(scope, {
          id,
          patientId,
          branchId: input.branchId,
          chargeId: input.chargeId,
          cashboxId,
          amountPiastres: input.amountPiastres,
          method: input.method,
          reference: input.reference,
          receiptNo,
          receivedBy: scope.userId,
          requestKey: input.requestKey,
          createdAt,
        })
        if (inserted) break
      }
      if (!inserted) {
        throw new AppError("INTERNAL_ERROR")
      }
      await r.insertAudit(scope, {
        id: deps.newId(),
        entity: "payment",
        entityId: id,
        action: "create",
        diffJson: {
          amountPiastres: input.amountPiastres,
          method: input.method,
        },
        createdAt,
      })
      return paymentDto({
        id,
        patientId,
        branchId: input.branchId,
        chargeId: input.chargeId,
        cashboxId,
        amountPiastres: input.amountPiastres,
        method: input.method,
        reference: input.reference,
        receiptNo,
        receivedBy: scope.userId,
        refundedPiastres: 0,
        createdAt,
      })
    },

    async getReceipt(scope, patientId, paymentId) {
      const found = await r.findReceipt(scope, patientId, paymentId)
      if (found === undefined) throw new AppError("NOT_FOUND")
      return {
        patientName: found.patientName,
        serviceNameAr: found.serviceNameAr,
        payment: paymentDto(found.payment),
      }
    },

    async searchPatients(scope, query) {
      const normalized = normalizePatientName(query.q)
      const offset = (query.page - 1) * query.pageSize
      if (normalized.length === 0) {
        return {
          data: [],
          page: query.page,
          pageSize: query.pageSize,
          total: 0,
        }
      }
      const found = await r.searchPatients(
        scope,
        normalized,
        query.pageSize,
        offset,
      )
      return {
        data: found.rows,
        page: query.page,
        pageSize: query.pageSize,
        total: found.total,
      }
    },
  }
}
