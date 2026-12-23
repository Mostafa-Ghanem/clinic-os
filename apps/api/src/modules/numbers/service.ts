import { cairoDayBounds, cairoWeekdayHour } from "@clinic-os/shared/free-slots"
import {
  type ClinicNumbers,
  type ClinicNumbersQuery,
  clinicNumbersSchema,
} from "@clinic-os/shared/numbers"
import { AppError } from "../../lib/http.ts"
import type { TenantContext } from "../../lib/tenancy.ts"
import {
  branchExists,
  countAttendance,
  countByUtcHour,
  countNewPatients,
  sumRevenue,
} from "./repo.ts"

export async function getClinicNumbers(
  scope: TenantContext,
  query: ClinicNumbersQuery,
  clock: () => Date,
): Promise<ClinicNumbers> {
  const branchId = query.branchId ?? null
  if (branchId !== null && !(await branchExists(scope, branchId))) {
    throw new AppError("NOT_FOUND")
  }
  const range = {
    startsAt: cairoDayBounds(query.from).startsAt,
    endsAt: cairoDayBounds(query.to).endsAt,
    branchId,
  }
  const revenue = await sumRevenue(scope, range)
  const attendance = await countAttendance(scope, range, clock().toISOString())
  const newPatients = await countNewPatients(scope, range)

  const hours = new Map<number, number>()
  for (const row of await countByUtcHour(scope, range)) {
    const { weekday, hour } = cairoWeekdayHour(row.hour)
    const key = weekday * 24 + hour
    hours.set(key, (hours.get(key) ?? 0) + row.total)
  }
  const decided = attendance.attended + attendance.noShow

  return clinicNumbersSchema.parse({
    from: query.from,
    to: query.to,
    branchId,
    revenue: {
      collectedPiastres: revenue.collected,
      refundedPiastres: revenue.refunded,
      netPiastres: revenue.collected - revenue.refunded,
    },
    attendance: {
      ...attendance,
      rateBasisPoints:
        decided === 0
          ? null
          : Math.round((attendance.attended * 10_000) / decided),
    },
    newPatients,
    busyHours: [...hours]
      .sort(([a], [b]) => a - b)
      .map(([key, appointments]) => ({
        weekday: Math.floor(key / 24),
        hour: key % 24,
        appointments,
      })),
  })
}
