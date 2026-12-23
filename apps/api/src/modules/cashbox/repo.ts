import { auditLog } from "@clinic-os/db/schema/audit"
import { cashboxSessions, expenses } from "@clinic-os/db/schema/billing"
import { branches } from "@clinic-os/db/schema/locations"
import type { Id, Instant } from "@clinic-os/shared/base"
import { expenseCategorySchema } from "@clinic-os/shared/billing"
import { and, eq, isNull, sql } from "drizzle-orm"
import { z } from "zod"
import type { TenantContext } from "../../lib/tenancy.ts"

export type ExpenseCategory = z.infer<typeof expenseCategorySchema>
export type CashboxAuditEntity = "cashbox_session" | "expense"

export interface DrawerRow {
  readonly id: Id
  readonly branchId: Id
  readonly userId: Id
  readonly closedBy: Id | null
  readonly openedAt: Instant
  readonly closedAt: Instant | null
  readonly openingPiastres: number
  readonly expectedPiastres: number | null
  readonly countedPiastres: number | null
}

export interface ExpenseRow {
  readonly id: Id
  readonly cashboxId: Id
  readonly category: ExpenseCategory
  readonly amountPiastres: number
  readonly note: string | null
  readonly createdAt: Instant
  readonly requestKey: string
}

export interface NewDrawerRow {
  readonly id: Id
  readonly branchId: Id
  readonly openedAt: Instant
  readonly openingPiastres: number
}

export interface NewExpenseRow {
  readonly id: Id
  readonly cashboxId: Id
  readonly category: ExpenseCategory
  readonly amountPiastres: number
  readonly note: string | null
  readonly requestKey: string
  readonly createdAt: Instant
}

export interface CloseDrawerRow {
  readonly id: Id
  readonly closedAt: Instant
  readonly expectedPiastres: number
  readonly countedPiastres: number
  readonly closedBy: Id
}

export interface CashboxAuditRow {
  readonly id: Id
  readonly entity: CashboxAuditEntity
  readonly entityId: Id
  readonly action: "create" | "update"
  readonly diffJson: Record<string, unknown>
  readonly createdAt: Instant
}

export interface ReportDrawerRow extends DrawerRow {
  readonly expectedPiastres: number
}

export interface FlowTotals {
  readonly cashPaymentPiastres: string
  readonly cashRefundPiastres: string
  readonly expensePiastres: string
  readonly openedCount: number
  readonly closedCount: number
  readonly closedDifferencePiastres: string
}

export interface MethodTotal {
  readonly method: string
  readonly amount: string
}

// Timestamps leave SQL as UTC ISO text, so no driver mapping is needed.
const OPENED_AT_UTC = sql<string>`to_char(${cashboxSessions.openedAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`
const CLOSED_AT_UTC = sql<
  string | null
>`to_char(${cashboxSessions.closedAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`
const EXPENSE_CREATED_AT_UTC = sql<string>`to_char(${expenses.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`

const DRAWER_COLUMNS = {
  id: cashboxSessions.id,
  branchId: cashboxSessions.branchId,
  userId: cashboxSessions.userId,
  closedBy: cashboxSessions.closedBy,
  openedAt: OPENED_AT_UTC,
  closedAt: CLOSED_AT_UTC,
  openingPiastres: cashboxSessions.openingPiastres,
  expectedPiastres: cashboxSessions.expectedPiastres,
  countedPiastres: cashboxSessions.countedPiastres,
}

const EXPENSE_COLUMNS = {
  id: expenses.id,
  cashboxId: expenses.cashboxSessionId,
  category: expenses.category,
  amountPiastres: expenses.amountPiastres,
  note: expenses.note,
  createdAt: EXPENSE_CREATED_AT_UTC,
  requestKey: expenses.requestKey,
}

// SQL aggregates come back as text so sums are never rounded by a driver.
const checkedSum = z.string().regex(/^-?[0-9]+$/)

export function toSafeSigned(value: string): number {
  const parsed = BigInt(checkedSum.parse(value))
  const min = BigInt(Number.MIN_SAFE_INTEGER)
  const max = BigInt(Number.MAX_SAFE_INTEGER)
  if (parsed < min || parsed > max) {
    throw new RangeError("Amount is outside the safe integer range")
  }
  return Number(parsed)
}

const sumRowSchema = z.object({
  cash_payments: checkedSum,
  cash_refunds: checkedSum,
  expenses: checkedSum,
})

const flowRowSchema = z.object({
  cash_payments: checkedSum,
  cash_refunds: checkedSum,
  expenses: checkedSum,
  opened_count: z.coerce.number().int().min(0),
  closed_count: z.coerce.number().int().min(0),
  closed_difference: checkedSum,
})

const methodTotalsSchema = z.array(
  z.object({ method: z.string(), amount: checkedSum }),
)

const reportDrawerSchema = z.array(
  z.object({
    id: z.string(),
    branch_id: z.string(),
    user_id: z.string(),
    closed_by: z.string().nullable(),
    opened_at: z.string(),
    closed_at: z.string().nullable(),
    opening_piastres: checkedSum,
    expected_piastres: checkedSum,
    counted_piastres: checkedSum.nullable(),
  }),
)

export async function findActiveBranch(
  scope: TenantContext,
  branchId: Id,
): Promise<boolean> {
  const rows = await scope.orm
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
  return rows.length === 1
}

export async function findOwnOpenDrawer(
  scope: TenantContext,
  branchId: Id,
): Promise<DrawerRow | undefined> {
  const [row] = await scope.orm
    .select(DRAWER_COLUMNS)
    .from(cashboxSessions)
    .where(
      and(
        eq(cashboxSessions.clinicId, scope.clinicId),
        eq(cashboxSessions.branchId, branchId),
        eq(cashboxSessions.userId, scope.userId),
        isNull(cashboxSessions.deletedAt),
        isNull(cashboxSessions.closedAt),
      ),
    )
    .limit(1)
  return row
}

// Step 1 of every drawer write: the drawer row locked in its own statement.
export async function lockDrawer(
  scope: TenantContext,
  cashboxId: Id,
): Promise<DrawerRow | undefined> {
  const [row] = await scope.orm
    .select(DRAWER_COLUMNS)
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
  return row
}

export async function insertDrawer(
  scope: TenantContext,
  row: NewDrawerRow,
): Promise<void> {
  await scope.orm.insert(cashboxSessions).values({
    id: row.id,
    clinicId: scope.clinicId,
    branchId: row.branchId,
    userId: scope.userId,
    openedAt: row.openedAt,
    openingPiastres: row.openingPiastres,
    createdAt: row.openedAt,
    updatedAt: row.openedAt,
  })
}

// Expected cash for one drawer, read after the drawer lock is held.
export async function sumDrawerFlows(
  scope: TenantContext,
  cashboxId: Id,
): Promise<{ cashPayments: number; cashRefunds: number; expenses: number }> {
  const rows = await scope.orm.execute(sql`
    SELECT
      COALESCE((
        SELECT SUM(p.amount_piastres) FROM public.payments AS p
        WHERE p.clinic_id = ${scope.clinicId}
          AND p.cashbox_session_id = ${cashboxId}
          AND p.method = 'cash'
      ), 0)::text AS cash_payments,
      COALESCE((
        SELECT SUM(r.amount_piastres) FROM public.payment_refunds AS r
        WHERE r.clinic_id = ${scope.clinicId}
          AND r.cashbox_session_id = ${cashboxId}
      ), 0)::text AS cash_refunds,
      COALESCE((
        SELECT SUM(e.amount_piastres) FROM public.expenses AS e
        WHERE e.clinic_id = ${scope.clinicId}
          AND e.cashbox_session_id = ${cashboxId}
      ), 0)::text AS expenses
  `)
  const row = sumRowSchema.parse(rows[0])
  return {
    cashPayments: toSafeSigned(row.cash_payments),
    cashRefunds: toSafeSigned(row.cash_refunds),
    expenses: toSafeSigned(row.expenses),
  }
}

export async function closeDrawer(
  scope: TenantContext,
  row: CloseDrawerRow,
  updatedAt: Instant,
): Promise<void> {
  await scope.orm
    .update(cashboxSessions)
    .set({
      closedAt: row.closedAt,
      expectedPiastres: row.expectedPiastres,
      countedPiastres: row.countedPiastres,
      closedBy: row.closedBy,
      updatedAt,
    })
    .where(
      and(
        eq(cashboxSessions.clinicId, scope.clinicId),
        eq(cashboxSessions.id, row.id),
        isNull(cashboxSessions.closedAt),
      ),
    )
}

export async function findExpenseByKey(
  scope: TenantContext,
  requestKey: string,
): Promise<ExpenseRow | undefined> {
  const [row] = await scope.orm
    .select(EXPENSE_COLUMNS)
    .from(expenses)
    .where(
      and(
        eq(expenses.clinicId, scope.clinicId),
        eq(expenses.createdBy, scope.userId),
        eq(expenses.requestKey, requestKey),
      ),
    )
    .limit(1)
  if (row === undefined) return undefined
  return { ...row, category: expenseCategorySchema.parse(row.category) }
}

export async function insertExpense(
  scope: TenantContext,
  row: NewExpenseRow,
): Promise<void> {
  await scope.orm.insert(expenses).values({
    id: row.id,
    clinicId: scope.clinicId,
    cashboxSessionId: row.cashboxId,
    category: row.category,
    amountPiastres: row.amountPiastres,
    note: row.note,
    createdBy: scope.userId,
    requestKey: row.requestKey,
    createdAt: row.createdAt,
  })
}

export async function insertCashboxAudit(
  scope: TenantContext,
  row: CashboxAuditRow,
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
    ip: null,
  })
}

// One statement for the flow totals of a branch on a half-open UTC interval.
export async function branchFlowTotals(
  scope: TenantContext,
  branchId: Id,
  startsAt: Instant,
  endsAt: Instant,
): Promise<FlowTotals> {
  const rows = await scope.orm.execute(sql`
    SELECT
      COALESCE((
        SELECT SUM(p.amount_piastres) FROM public.payments AS p
        WHERE p.clinic_id = ${scope.clinicId}
          AND p.branch_id = ${branchId}
          AND p.method = 'cash'
          AND p.created_at >= ${startsAt} AND p.created_at < ${endsAt}
      ), 0)::text AS cash_payments,
      COALESCE((
        SELECT SUM(r.amount_piastres) FROM public.payment_refunds AS r
        JOIN public.payments AS p
          ON p.clinic_id = r.clinic_id AND p.id = r.payment_id
        WHERE r.clinic_id = ${scope.clinicId}
          AND p.branch_id = ${branchId}
          AND p.method = 'cash'
          AND r.created_at >= ${startsAt} AND r.created_at < ${endsAt}
      ), 0)::text AS cash_refunds,
      COALESCE((
        SELECT SUM(e.amount_piastres) FROM public.expenses AS e
        JOIN public.cashbox_sessions AS s
          ON s.clinic_id = e.clinic_id AND s.id = e.cashbox_session_id
        WHERE e.clinic_id = ${scope.clinicId}
          AND s.branch_id = ${branchId}
          AND e.created_at >= ${startsAt} AND e.created_at < ${endsAt}
      ), 0)::text AS expenses,
      (
        SELECT COUNT(*)::int FROM public.cashbox_sessions AS s
        WHERE s.clinic_id = ${scope.clinicId}
          AND s.branch_id = ${branchId}
          AND s.deleted_at IS NULL
          AND s.opened_at >= ${startsAt} AND s.opened_at < ${endsAt}
      ) AS opened_count,
      (
        SELECT COUNT(*)::int FROM public.cashbox_sessions AS s
        WHERE s.clinic_id = ${scope.clinicId}
          AND s.branch_id = ${branchId}
          AND s.deleted_at IS NULL
          AND s.closed_at >= ${startsAt} AND s.closed_at < ${endsAt}
      ) AS closed_count,
      COALESCE((
        SELECT SUM(s.counted_piastres - s.expected_piastres)
        FROM public.cashbox_sessions AS s
        WHERE s.clinic_id = ${scope.clinicId}
          AND s.branch_id = ${branchId}
          AND s.deleted_at IS NULL
          AND s.closed_at >= ${startsAt} AND s.closed_at < ${endsAt}
      ), 0)::text AS closed_difference
  `)
  const row = flowRowSchema.parse(rows[0])
  return {
    cashPaymentPiastres: row.cash_payments,
    cashRefundPiastres: row.cash_refunds,
    expensePiastres: row.expenses,
    openedCount: row.opened_count,
    closedCount: row.closed_count,
    closedDifferencePiastres: row.closed_difference,
  }
}

// Non-cash payments grouped by method for one branch and interval.
export async function nonCashPaymentTotals(
  scope: TenantContext,
  branchId: Id,
  startsAt: Instant,
  endsAt: Instant,
): Promise<MethodTotal[]> {
  const rows = await scope.orm.execute(sql`
    SELECT p.method AS method, COALESCE(SUM(p.amount_piastres), 0)::text AS amount
    FROM public.payments AS p
    WHERE p.clinic_id = ${scope.clinicId}
      AND p.branch_id = ${branchId}
      AND p.method <> 'cash'
      AND p.created_at >= ${startsAt} AND p.created_at < ${endsAt}
    GROUP BY p.method
  `)
  return methodTotalsSchema.parse(rows)
}

// Non-cash refunds are grouped by the method of the payment they reverse.
export async function nonCashRefundTotals(
  scope: TenantContext,
  branchId: Id,
  startsAt: Instant,
  endsAt: Instant,
): Promise<MethodTotal[]> {
  const rows = await scope.orm.execute(sql`
    SELECT p.method AS method, COALESCE(SUM(r.amount_piastres), 0)::text AS amount
    FROM public.payment_refunds AS r
    JOIN public.payments AS p
      ON p.clinic_id = r.clinic_id AND p.id = r.payment_id
    WHERE r.clinic_id = ${scope.clinicId}
      AND p.branch_id = ${branchId}
      AND p.method <> 'cash'
      AND r.created_at >= ${startsAt} AND r.created_at < ${endsAt}
    GROUP BY p.method
  `)
  return methodTotalsSchema.parse(rows)
}

// Every drawer opened, closed or still open during the interval. An open
// drawer carries its current expected cash; a closed one its stored value.
export async function reportDrawers(
  scope: TenantContext,
  branchId: Id,
  startsAt: Instant,
  endsAt: Instant,
): Promise<ReportDrawerRow[]> {
  const rows = await scope.orm.execute(sql`
    SELECT
      s.id AS id,
      s.branch_id AS branch_id,
      s.user_id AS user_id,
      s.closed_by AS closed_by,
      to_char(s.opened_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS opened_at,
      to_char(s.closed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS closed_at,
      s.opening_piastres::text AS opening_piastres,
      (CASE
        WHEN s.closed_at IS NULL THEN (
          s.opening_piastres
          + COALESCE((
              SELECT SUM(p.amount_piastres) FROM public.payments AS p
              WHERE p.clinic_id = s.clinic_id
                AND p.cashbox_session_id = s.id
                AND p.method = 'cash'
            ), 0)
          - COALESCE((
              SELECT SUM(r.amount_piastres) FROM public.payment_refunds AS r
              WHERE r.clinic_id = s.clinic_id
                AND r.cashbox_session_id = s.id
            ), 0)
          - COALESCE((
              SELECT SUM(e.amount_piastres) FROM public.expenses AS e
              WHERE e.clinic_id = s.clinic_id
                AND e.cashbox_session_id = s.id
            ), 0)
        )
        ELSE s.expected_piastres
      END)::text AS expected_piastres,
      s.counted_piastres::text AS counted_piastres
    FROM public.cashbox_sessions AS s
    WHERE s.clinic_id = ${scope.clinicId}
      AND s.branch_id = ${branchId}
      AND s.deleted_at IS NULL
      AND s.opened_at < ${endsAt}
      AND (s.closed_at IS NULL OR s.closed_at >= ${startsAt})
    ORDER BY s.opened_at ASC, s.id ASC
  `)
  return reportDrawerSchema.parse(rows).map((row) => ({
    id: row.id,
    branchId: row.branch_id,
    userId: row.user_id,
    closedBy: row.closed_by,
    openedAt: row.opened_at,
    closedAt: row.closed_at,
    openingPiastres: toSafeSigned(row.opening_piastres),
    expectedPiastres: toSafeSigned(row.expected_piastres),
    countedPiastres:
      row.counted_piastres === null ? null : toSafeSigned(row.counted_piastres),
  }))
}
