import { branches } from "@clinic-os/db/schema/locations"
import type { Id, Instant } from "@clinic-os/shared/base"
import { and, eq, isNull, sql } from "drizzle-orm"
import { z } from "zod"
import type { TenantContext } from "../../lib/tenancy.ts"

export interface NumbersRange {
  readonly startsAt: Instant
  readonly endsAt: Instant
  readonly branchId: Id | null
}

const sum = z.coerce.number().int().min(0)

export async function branchExists(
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

export async function sumRevenue(scope: TenantContext, range: NumbersRange) {
  const paymentBranch =
    range.branchId === null ? sql`TRUE` : sql`p.branch_id = ${range.branchId}`
  const [row] = await scope.orm.execute(sql`
    SELECT
      (
        SELECT COALESCE(SUM(p.amount_piastres), 0)::text
        FROM payments AS p
        WHERE p.clinic_id = ${scope.clinicId}
          AND p.created_at >= ${range.startsAt}
          AND p.created_at < ${range.endsAt}
          AND ${paymentBranch}
      ) AS collected,
      (
        SELECT COALESCE(SUM(r.amount_piastres), 0)::text
        FROM payment_refunds AS r
        JOIN payments AS p
          ON p.clinic_id = r.clinic_id AND p.id = r.payment_id
        WHERE r.clinic_id = ${scope.clinicId}
          AND r.created_at >= ${range.startsAt}
          AND r.created_at < ${range.endsAt}
          AND ${paymentBranch}
      ) AS refunded
  `)
  return z.object({ collected: sum, refunded: sum }).parse(row)
}

const appointmentBranch = (range: NumbersRange) =>
  range.branchId === null ? sql`TRUE` : sql`a.branch_id = ${range.branchId}`

export async function countAttendance(
  scope: TenantContext,
  range: NumbersRange,
  now: Instant,
) {
  const [row] = await scope.orm.execute(sql`
    SELECT
      COUNT(*) FILTER (WHERE a.status IN ('arrived', 'in_room', 'done'))::text AS attended,
      COUNT(*) FILTER (WHERE a.status = 'no_show')::text AS "noShow",
      COUNT(*) FILTER (WHERE a.status = 'cancelled')::text AS cancelled,
      COUNT(*) FILTER (WHERE a.status IN ('booked', 'confirmed') AND a.ends_at <= ${now})::text AS unresolved
    FROM appointments AS a
    WHERE a.clinic_id = ${scope.clinicId}
      AND a.deleted_at IS NULL
      AND a.starts_at >= ${range.startsAt}
      AND a.starts_at < ${range.endsAt}
      AND ${appointmentBranch(range)}
  `)
  return z
    .object({ attended: sum, noShow: sum, cancelled: sum, unresolved: sum })
    .parse(row)
}

// Patients have no branch. With a branch filter, a new patient belongs to the
// branch of their first appointment that was not cancelled.
export async function countNewPatients(
  scope: TenantContext,
  range: NumbersRange,
): Promise<number> {
  const branch =
    range.branchId === null
      ? sql`TRUE`
      : sql`(
          SELECT a.branch_id FROM appointments AS a
          WHERE a.clinic_id = pt.clinic_id
            AND a.patient_id = pt.id
            AND a.deleted_at IS NULL
            AND a.status <> 'cancelled'
          ORDER BY a.starts_at, a.id
          LIMIT 1
        ) = ${range.branchId}`
  const [row] = await scope.orm.execute(sql`
    SELECT COUNT(*)::text AS total
    FROM patients AS pt
    WHERE pt.clinic_id = ${scope.clinicId}
      AND pt.deleted_at IS NULL
      AND pt.created_at >= ${range.startsAt}
      AND pt.created_at < ${range.endsAt}
      AND ${branch}
  `)
  return z.object({ total: sum }).parse(row).total
}

// Grouped by UTC hour; Cairo offsets are whole hours, and the service converts.
export async function countByUtcHour(
  scope: TenantContext,
  range: NumbersRange,
) {
  const rows = await scope.orm.execute(sql`
    SELECT
      to_char(date_trunc('hour', a.starts_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD"T"HH24:00:00.000"Z"') AS hour,
      COUNT(*)::text AS total
    FROM appointments AS a
    WHERE a.clinic_id = ${scope.clinicId}
      AND a.deleted_at IS NULL
      AND a.status <> 'cancelled'
      AND a.starts_at >= ${range.startsAt}
      AND a.starts_at < ${range.endsAt}
      AND ${appointmentBranch(range)}
    GROUP BY 1
  `)
  return z.array(z.object({ hour: z.string(), total: sum })).parse(rows)
}
