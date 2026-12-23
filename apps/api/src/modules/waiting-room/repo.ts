import { queueEntries } from "@clinic-os/db/schema/appointment-records"
import { branches } from "@clinic-os/db/schema/locations"
import { appointments } from "@clinic-os/db/schema/scheduling"
import type { Id } from "@clinic-os/shared/base"
import type { CairoDayBounds } from "@clinic-os/shared/free-slots"
import {
  type WaitingRow,
  waitingRowSchema,
} from "@clinic-os/shared/patient-records"
import { and, asc, eq, gte, inArray, isNull, lt } from "drizzle-orm"
import type { TenantContext } from "../../lib/tenancy.ts"

const WAITING_APPOINTMENT_STATUSES = ["arrived", "in_room"] as const

// Only position, booking code and status leave this query.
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

export async function findWaitingRows(
  scope: TenantContext,
  branchId: Id,
  bounds: CairoDayBounds,
): Promise<WaitingRow[]> {
  const rows = await scope.orm
    .select({
      position: queueEntries.position,
      bookingCode: appointments.bookingCode,
      status: appointments.status,
    })
    .from(queueEntries)
    .innerJoin(
      appointments,
      and(
        eq(appointments.clinicId, queueEntries.clinicId),
        eq(appointments.id, queueEntries.appointmentId),
      ),
    )
    .where(
      and(
        eq(queueEntries.clinicId, scope.clinicId),
        eq(appointments.branchId, branchId),
        gte(appointments.startsAt, bounds.startsAt),
        lt(appointments.startsAt, bounds.endsAt),
        isNull(queueEntries.deletedAt),
        isNull(queueEntries.leftAt),
        isNull(appointments.deletedAt),
        inArray(appointments.status, [...WAITING_APPOINTMENT_STATUSES]),
      ),
    )
    .orderBy(asc(queueEntries.position), asc(queueEntries.id))
  return rows.map((row) => waitingRowSchema.parse(row))
}
