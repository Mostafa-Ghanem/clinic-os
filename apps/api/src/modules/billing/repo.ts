import { type AuditAction, auditLog } from "@clinic-os/db/schema/audit"
import {
  cashboxSessions,
  charges,
  type PaymentMethod,
  payments,
} from "@clinic-os/db/schema/billing"
import { branches } from "@clinic-os/db/schema/locations"
import { patients } from "@clinic-os/db/schema/patients"
import { appointments } from "@clinic-os/db/schema/scheduling"
import { services } from "@clinic-os/db/schema/services"
import type { Id, Instant } from "@clinic-os/shared/base"
import { bigintToSafeSigned } from "@clinic-os/shared/billing"
import { and, desc, eq, isNull, sql } from "drizzle-orm"
import { z } from "zod"
import type { TenantContext } from "../../lib/tenancy.ts"

export interface ChargeRow {
  readonly id: Id
  readonly patientId: Id
  readonly serviceId: Id
  readonly appointmentId: Id | null
  readonly amountPiastres: number
  readonly discountPiastres: number
  readonly linkedPaidPiastres: number
  readonly createdAt: Instant
  readonly voided: boolean
}

export interface PaymentRow {
  readonly id: Id
  readonly patientId: Id
  readonly branchId: Id
  readonly chargeId: Id | null
  readonly cashboxId: Id | null
  readonly amountPiastres: number
  readonly method: PaymentMethod
  readonly reference: string | null
  readonly receiptNo: string
  readonly receivedBy: Id | null
  readonly refundedPiastres: number
  readonly createdAt: Instant
}

export interface CashboxLock {
  readonly id: Id
  readonly branchId: Id
  readonly userId: Id
  readonly closedAt: Instant | null
}

export interface LedgerAggregates {
  readonly patientExists: boolean
  readonly chargesPiastres: number
  readonly discountPiastres: number
  readonly voidedPiastres: number
  readonly paymentsPiastres: number
  readonly refundedPiastres: number
}

export interface ReceiptRow {
  readonly patientName: string
  readonly serviceNameAr: string | null
  readonly payment: PaymentRow
}

export interface NewChargeRow {
  readonly id: Id
  readonly patientId: Id
  readonly serviceId: Id
  readonly appointmentId: Id | null
  readonly amountPiastres: number
  readonly discountPiastres: number
  readonly requestKey: Id
  readonly createdBy: Id
  readonly createdAt: Instant
}

export interface NewPaymentRow {
  readonly id: Id
  readonly patientId: Id
  readonly branchId: Id
  readonly chargeId: Id | null
  readonly cashboxId: Id | null
  readonly amountPiastres: number
  readonly method: PaymentMethod
  readonly reference: string | null
  readonly receiptNo: string
  readonly receivedBy: Id
  readonly requestKey: Id
  readonly createdAt: Instant
}

export interface AuditRow {
  readonly id: Id
  readonly entity: "charge" | "payment"
  readonly entityId: Id
  readonly action: AuditAction
  readonly diffJson: Record<string, unknown>
  readonly createdAt: Instant
}

const aggregateRowSchema = z.object({
  patientExists: z.boolean(),
  charges: z.string(),
  discounts: z.string(),
  voided: z.string(),
  payments: z.string(),
  refunds: z.string(),
})

const patientSearchRowSchema = z.object({
  total: z.coerce.number().int().min(0),
  rows: z.array(z.object({ id: z.string(), fullName: z.string() })),
})

function toUtcInstant(value: string): Instant {
  const normalized = value.replace(" ", "T").replace(/([+-][0-9]{2})$/, "$1:00")
  const parsed = new Date(normalized)
  if (Number.isNaN(parsed.getTime())) {
    throw new Error("Invalid database timestamp")
  }
  return parsed.toISOString()
}

function toMoney(value: unknown): number {
  return bigintToSafeSigned(BigInt(String(value)))
}

// Step 1 of every money write: the live patient row, locked in its own statement.
export async function lockPatient(
  scope: TenantContext,
  patientId: Id,
): Promise<{ readonly id: Id; readonly fullName: string } | undefined> {
  const [row] = await scope.orm
    .select({ id: patients.id, fullName: patients.fullName })
    .from(patients)
    .where(
      and(
        eq(patients.clinicId, scope.clinicId),
        eq(patients.id, patientId),
        isNull(patients.deletedAt),
      ),
    )
    .limit(1)
    .for("no key update")
  return row
}

export async function lockCashbox(
  scope: TenantContext,
  cashboxId: Id,
): Promise<CashboxLock | undefined> {
  const [row] = await scope.orm
    .select({
      id: cashboxSessions.id,
      branchId: cashboxSessions.branchId,
      userId: cashboxSessions.userId,
      closedAt: cashboxSessions.closedAt,
    })
    .from(cashboxSessions)
    .where(
      and(
        eq(cashboxSessions.clinicId, scope.clinicId),
        eq(cashboxSessions.id, cashboxId),
        isNull(cashboxSessions.deletedAt),
      ),
    )
    .limit(1)
    .for("update")
  if (row === undefined) return undefined
  return {
    ...row,
    closedAt: row.closedAt === null ? null : toUtcInstant(row.closedAt),
  }
}

export async function findLiveBranch(
  scope: TenantContext,
  branchId: Id,
): Promise<boolean> {
  const [row] = await scope.orm
    .select({ id: branches.id })
    .from(branches)
    .where(
      and(
        eq(branches.clinicId, scope.clinicId),
        eq(branches.id, branchId),
        isNull(branches.deletedAt),
      ),
    )
    .limit(1)
  return row !== undefined
}

export async function findActiveService(
  scope: TenantContext,
  serviceId: Id,
): Promise<
  | { readonly id: Id; readonly nameAr: string; readonly pricePiastres: number }
  | undefined
> {
  const [row] = await scope.orm
    .select({
      id: services.id,
      nameAr: services.nameAr,
      pricePiastres: services.pricePiastres,
    })
    .from(services)
    .where(
      and(
        eq(services.clinicId, scope.clinicId),
        eq(services.id, serviceId),
        isNull(services.deletedAt),
      ),
    )
    .limit(1)
  return row
}

export async function findActiveAppointment(
  scope: TenantContext,
  appointmentId: Id,
): Promise<
  | {
      readonly id: Id
      readonly patientId: Id
      readonly serviceId: Id
      readonly branchId: Id
    }
  | undefined
> {
  const [row] = await scope.orm
    .select({
      id: appointments.id,
      patientId: appointments.patientId,
      serviceId: appointments.serviceId,
      branchId: appointments.branchId,
    })
    .from(appointments)
    .where(
      and(
        eq(appointments.clinicId, scope.clinicId),
        eq(appointments.id, appointmentId),
        isNull(appointments.deletedAt),
      ),
    )
    .limit(1)
  return row
}

const chargeColumns = {
  id: charges.id,
  patientId: charges.patientId,
  serviceId: charges.serviceId,
  appointmentId: charges.appointmentId,
  amountPiastres: charges.amountPiastres,
  discountPiastres: charges.discountPiastres,
  createdAt: charges.createdAt,
  // Correlated subqueries use explicit names: drizzle would render bare columns.
  voided: sql<boolean>`EXISTS (SELECT 1 FROM charge_voids AS cv WHERE cv.clinic_id = charges.clinic_id AND cv.charge_id = charges.id)`,
  linkedPaidPiastres: sql<string>`(
    COALESCE((SELECT SUM(p.amount_piastres) FROM payments AS p
      WHERE p.clinic_id = charges.clinic_id AND p.charge_id = charges.id), 0)
    - COALESCE((SELECT SUM(r.amount_piastres) FROM payment_refunds AS r
      JOIN payments AS p ON p.clinic_id = r.clinic_id AND p.id = r.payment_id
      WHERE r.clinic_id = charges.clinic_id AND p.charge_id = charges.id), 0)
  )::text`,
}

type ChargeSelectRow = {
  id: string
  patientId: string
  serviceId: string
  appointmentId: string | null
  amountPiastres: number
  discountPiastres: number
  createdAt: string
  voided: boolean
  linkedPaidPiastres: string
}

function toChargeRow(row: ChargeSelectRow): ChargeRow {
  return {
    ...row,
    linkedPaidPiastres: toMoney(row.linkedPaidPiastres),
    createdAt: toUtcInstant(row.createdAt),
  }
}

export async function findCharge(
  scope: TenantContext,
  chargeId: Id,
): Promise<ChargeRow | undefined> {
  const [row] = await scope.orm
    .select(chargeColumns)
    .from(charges)
    .where(and(eq(charges.clinicId, scope.clinicId), eq(charges.id, chargeId)))
    .limit(1)
  return row === undefined ? undefined : toChargeRow(row)
}

export async function findChargeByRequestKey(
  scope: TenantContext,
  actorId: Id,
  requestKey: Id,
): Promise<ChargeRow | undefined> {
  const [row] = await scope.orm
    .select(chargeColumns)
    .from(charges)
    .where(
      and(
        eq(charges.clinicId, scope.clinicId),
        eq(charges.createdBy, actorId),
        eq(charges.requestKey, requestKey),
      ),
    )
    .limit(1)
  return row === undefined ? undefined : toChargeRow(row)
}

// Duplicate guard: one unvoided charge per appointment and service pair.
export async function findUnvoidedChargeForPair(
  scope: TenantContext,
  appointmentId: Id,
  serviceId: Id,
): Promise<ChargeRow | undefined> {
  const [row] = await scope.orm
    .select(chargeColumns)
    .from(charges)
    .where(
      and(
        eq(charges.clinicId, scope.clinicId),
        eq(charges.appointmentId, appointmentId),
        eq(charges.serviceId, serviceId),
        sql`NOT EXISTS (SELECT 1 FROM charge_voids AS cv WHERE cv.clinic_id = charges.clinic_id AND cv.charge_id = charges.id)`,
      ),
    )
    .limit(1)
  return row === undefined ? undefined : toChargeRow(row)
}

export async function insertCharge(
  scope: TenantContext,
  row: NewChargeRow,
): Promise<void> {
  await scope.orm.insert(charges).values({
    id: row.id,
    clinicId: scope.clinicId,
    patientId: row.patientId,
    serviceId: row.serviceId,
    appointmentId: row.appointmentId,
    amountPiastres: row.amountPiastres,
    discountPiastres: row.discountPiastres,
    createdBy: row.createdBy,
    requestKey: row.requestKey,
    createdAt: row.createdAt,
  })
}

const paymentSelect = {
  id: payments.id,
  patientId: payments.patientId,
  branchId: payments.branchId,
  chargeId: payments.chargeId,
  cashboxId: payments.cashboxSessionId,
  amountPiastres: payments.amountPiastres,
  method: payments.method,
  reference: payments.reference,
  receiptNo: payments.receiptNo,
  receivedBy: payments.receivedBy,
  createdAt: payments.createdAt,
  refundedPiastres: sql<string>`COALESCE((SELECT SUM(pr.amount_piastres) FROM payment_refunds AS pr WHERE pr.clinic_id = payments.clinic_id AND pr.payment_id = payments.id), 0)::text`,
}

type PaymentSelectRow = {
  id: string
  patientId: string
  branchId: string
  chargeId: string | null
  cashboxId: string | null
  amountPiastres: number
  method: PaymentMethod
  reference: string | null
  receiptNo: string
  receivedBy: string | null
  createdAt: string
  refundedPiastres: string
}

function toPaymentRow(row: PaymentSelectRow): PaymentRow {
  return {
    ...row,
    createdAt: toUtcInstant(row.createdAt),
    refundedPiastres: toMoney(row.refundedPiastres),
  }
}

export async function findPaymentByRequestKey(
  scope: TenantContext,
  actorId: Id,
  requestKey: Id,
): Promise<PaymentRow | undefined> {
  const [row] = await scope.orm
    .select(paymentSelect)
    .from(payments)
    .where(
      and(
        eq(payments.clinicId, scope.clinicId),
        eq(payments.receivedBy, actorId),
        eq(payments.requestKey, requestKey),
      ),
    )
    .limit(1)
  return row === undefined ? undefined : toPaymentRow(row)
}

export async function insertPayment(
  scope: TenantContext,
  row: NewPaymentRow,
): Promise<boolean> {
  const inserted = await scope.orm
    .insert(payments)
    .values({
      id: row.id,
      clinicId: scope.clinicId,
      patientId: row.patientId,
      branchId: row.branchId,
      chargeId: row.chargeId,
      cashboxSessionId: row.cashboxId,
      amountPiastres: row.amountPiastres,
      method: row.method,
      reference: row.reference,
      receiptNo: row.receiptNo,
      receivedBy: row.receivedBy,
      requestKey: row.requestKey,
      createdAt: row.createdAt,
    })
    .onConflictDoNothing({
      target: [payments.clinicId, payments.receiptNo],
    })
    .returning({ id: payments.id })
  return inserted.length > 0
}

// Outstanding money on a charge: linked payments minus their refunds.
export async function linkedPaidPiastres(
  scope: TenantContext,
  chargeId: Id,
): Promise<number> {
  // Explicit aliases: drizzle renders bare column names inside subqueries.
  const rows = await scope.orm.execute(sql`
    SELECT (
      COALESCE((SELECT SUM(p.amount_piastres) FROM payments AS p
        WHERE p.clinic_id = ${scope.clinicId} AND p.charge_id = ${chargeId}), 0)
      - COALESCE((SELECT SUM(r.amount_piastres) FROM payment_refunds AS r
        JOIN payments AS p ON p.clinic_id = r.clinic_id AND p.id = r.payment_id
        WHERE r.clinic_id = ${scope.clinicId} AND p.charge_id = ${chargeId}), 0)
    )::text AS paid
  `)
  const [first] = rows as unknown as Array<{ paid: string }>
  return toMoney(first?.paid ?? 0)
}

export async function ledgerAggregates(
  scope: TenantContext,
  patientId: Id,
): Promise<LedgerAggregates> {
  const rows = await scope.orm.execute(sql`
    SELECT
      EXISTS (SELECT 1 FROM patients AS pt WHERE pt.clinic_id = ${scope.clinicId}
        AND pt.id = ${patientId} AND pt.deleted_at IS NULL) AS "patientExists",
      (SELECT COALESCE(SUM(ch.amount_piastres), 0)::text FROM charges AS ch
        WHERE ch.clinic_id = ${scope.clinicId} AND ch.patient_id = ${patientId}) AS charges,
      (SELECT COALESCE(SUM(ch.discount_piastres), 0)::text FROM charges AS ch
        WHERE ch.clinic_id = ${scope.clinicId} AND ch.patient_id = ${patientId}) AS discounts,
      (SELECT COALESCE(SUM(cv.amount_piastres), 0)::text FROM charge_voids AS cv
        WHERE cv.clinic_id = ${scope.clinicId} AND cv.patient_id = ${patientId}) AS voided,
      (SELECT COALESCE(SUM(p.amount_piastres), 0)::text FROM payments AS p
        WHERE p.clinic_id = ${scope.clinicId} AND p.patient_id = ${patientId}) AS payments,
      (SELECT COALESCE(SUM(r.amount_piastres), 0)::text FROM payment_refunds AS r
        WHERE r.clinic_id = ${scope.clinicId} AND r.patient_id = ${patientId}) AS refunds
  `)
  const row = aggregateRowSchema.parse(rows[0])
  return {
    patientExists: row.patientExists,
    chargesPiastres: toMoney(row.charges),
    discountPiastres: toMoney(row.discounts),
    voidedPiastres: toMoney(row.voided),
    paymentsPiastres: toMoney(row.payments),
    refundedPiastres: toMoney(row.refunds),
  }
}

export async function chargePage(
  scope: TenantContext,
  patientId: Id,
  limit: number,
  offset: number,
): Promise<ChargeRow[]> {
  const rows = await scope.orm
    .select(chargeColumns)
    .from(charges)
    .where(
      and(
        eq(charges.clinicId, scope.clinicId),
        eq(charges.patientId, patientId),
      ),
    )
    .orderBy(desc(charges.createdAt), desc(charges.id))
    .limit(limit)
    .offset(offset)
  return rows.map(toChargeRow)
}

export async function paymentPage(
  scope: TenantContext,
  patientId: Id,
  limit: number,
  offset: number,
): Promise<PaymentRow[]> {
  const rows = await scope.orm
    .select(paymentSelect)
    .from(payments)
    .where(
      and(
        eq(payments.clinicId, scope.clinicId),
        eq(payments.patientId, patientId),
      ),
    )
    .orderBy(desc(payments.createdAt), desc(payments.id))
    .limit(limit)
    .offset(offset)
  return rows.map(toPaymentRow)
}

export async function findReceipt(
  scope: TenantContext,
  patientId: Id,
  paymentId: Id,
): Promise<ReceiptRow | undefined> {
  const [row] = await scope.orm
    .select({
      payment: paymentSelect,
      patientName: patients.fullName,
      serviceNameAr: services.nameAr,
    })
    .from(payments)
    .innerJoin(
      patients,
      and(
        eq(patients.clinicId, payments.clinicId),
        eq(patients.id, payments.patientId),
      ),
    )
    .leftJoin(
      charges,
      and(
        eq(charges.clinicId, payments.clinicId),
        eq(charges.id, payments.chargeId),
      ),
    )
    .leftJoin(
      services,
      and(
        eq(services.clinicId, charges.clinicId),
        eq(services.id, charges.serviceId),
      ),
    )
    .where(
      and(
        eq(payments.clinicId, scope.clinicId),
        eq(payments.id, paymentId),
        eq(payments.patientId, patientId),
      ),
    )
    .limit(1)
  if (row === undefined) return undefined
  return {
    patientName: row.patientName,
    serviceNameAr: row.serviceNameAr ?? null,
    payment: toPaymentRow(row.payment),
  }
}

// One statement: the match count and the requested page share a snapshot.
export async function searchPatients(
  scope: TenantContext,
  normalizedPrefix: string,
  limit: number,
  offset: number,
): Promise<{
  readonly total: number
  readonly rows: Array<{ id: Id; fullName: string }>
}> {
  const rows = await scope.orm.execute(sql`
    SELECT
      COUNT(*)::text AS total,
      COALESCE(
        json_agg(json_build_object('id', id, 'fullName', full_name)
          ORDER BY rn) FILTER (WHERE rn > ${offset} AND rn <= ${offset + limit}),
        '[]'::json
      ) AS rows
    FROM (
      SELECT pt.id AS id, pt.full_name AS full_name,
        ROW_NUMBER() OVER (ORDER BY pt.full_name_normalized, pt.id) AS rn
      FROM patients AS pt
      WHERE pt.clinic_id = ${scope.clinicId}
        AND pt.deleted_at IS NULL
        AND starts_with(pt.full_name_normalized, ${normalizedPrefix})
    ) AS matched
  `)
  const parsed = patientSearchRowSchema.parse({
    total: (rows[0] as { total?: unknown } | undefined)?.total,
    rows: parseJsonArray((rows[0] as { rows?: unknown } | undefined)?.rows),
  })
  return { total: parsed.total, rows: parsed.rows }
}

export async function insertAudit(
  scope: TenantContext,
  row: AuditRow,
): Promise<void> {
  await scope.orm.insert(auditLog).values({
    id: row.id,
    clinicId: scope.clinicId,
    actorId: scope.userId,
    entity: row.entity,
    entityId: row.entityId,
    action: row.action,
    diffJson: row.diffJson,
    createdAt: row.createdAt,
  })
}

// Drivers may return json aggregates as text or as parsed values.
function parseJsonArray(value: unknown): unknown {
  return typeof value === "string" ? JSON.parse(value) : value
}
