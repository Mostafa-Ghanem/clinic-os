import type { Appointment } from "@clinic-os/shared/appointments"
import { cairoDate } from "@clinic-os/shared/free-slots"
import { getClinicDay } from "../scheduling/api.ts"

// The API lists appointments by day only, so coming visits are read day by day.
export const COMING_DAYS = 30
const AT_ONCE = 5

export const comingVisitsKey = (clinicId: string, patientId: string) =>
  ["appointments", clinicId, "patient-coming", patientId] as const

export function daysAfter(day: string, count: number): string[] {
  const start = Date.parse(`${day}T12:00:00Z`)
  return Array.from({ length: count }, (_, index) =>
    new Date(start + (index + 1) * 86_400_000).toISOString().slice(0, 10),
  )
}

export async function getComingVisits(
  clinicId: string,
  patientId: string,
  signal?: AbortSignal,
): Promise<Appointment[]> {
  const days = daysAfter(cairoDate(new Date().toISOString()), COMING_DAYS)
  const rows: Appointment[] = []
  for (let from = 0; from < days.length; from += AT_ONCE) {
    const found = await Promise.all(
      days
        .slice(from, from + AT_ONCE)
        .map((day) => getClinicDay(clinicId, day, signal)),
    )
    rows.push(...found.flat().filter((row) => row.patientId === patientId))
  }
  return rows
}
