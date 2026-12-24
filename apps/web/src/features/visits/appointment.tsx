import type { Locale } from "@clinic-os/i18n"
import { direction, featureTranslator, translate } from "@clinic-os/i18n"
import type { Appointment } from "@clinic-os/shared/appointments"
import { cairoDate } from "@clinic-os/shared/free-slots"
import type { Visit } from "@clinic-os/shared/visits"
import { Button } from "@clinic-os/ui/controls"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { ApiError, formatCairoTime } from "../../lib/client.ts"
import {
  getAppointment,
  getClinicDay,
  patchAppointment,
} from "../scheduling/api.ts"
import calendarAr from "../scheduling/calendar/ar.json" with { type: "json" }
import calendarEn from "../scheduling/calendar/en.json" with { type: "json" }
import { createVisit, listVisits } from "./api.ts"
import ar from "./ar.json" with { type: "json" }
import en from "./en.json" with { type: "json" }

const visitT = featureTranslator(ar, en)
const calendarT = featureTranslator(calendarAr, calendarEn)

export const patientTodayKey = (clinicId: string, patientId: string) =>
  ["appointments", clinicId, "patient-today", patientId] as const

export const appointmentKey = (clinicId: string, appointmentId: string) =>
  ["appointments", clinicId, "detail", appointmentId] as const

export async function getPatientToday(
  clinicId: string,
  patientId: string,
  signal?: AbortSignal,
): Promise<Appointment[]> {
  const today = cairoDate(new Date().toISOString())
  const rows = await getClinicDay(clinicId, today, signal)
  return rows.filter((row) => row.patientId === patientId)
}

// The appointment a visit started now belongs to: the patient in the room, else
// the one who arrived, else one finished before its notes were written.
export function appointmentForVisit(
  today: readonly Appointment[],
  visits: readonly Pick<Visit, "appointmentId">[],
  providerId: string | null,
): Appointment | null {
  const linked = new Set(visits.map((visit) => visit.appointmentId))
  const open = today
    .filter(
      (row) =>
        !linked.has(row.id) &&
        (providerId === null || row.providerId === providerId),
    )
    .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt))
  for (const status of ["in_room", "arrived", "done"] as const) {
    const found = open.find((row) => row.status === status)
    if (found !== undefined) return found
  }
  return null
}

// Reads the day again first, so the link never rests on a stale screen. A
// failed read stops the start instead of saving a visit with no appointment.
export async function startVisit(
  clinicId: string,
  patientId: string,
  providerId: string,
): Promise<Visit> {
  const today = await getPatientToday(clinicId, patientId)
  const visits =
    today.length === 0
      ? []
      : (await listVisits(clinicId, patientId, { page: 1 })).data
  const appointment = appointmentForVisit(today, visits, providerId)
  if (appointment?.status === "arrived") {
    await patchAppointment(clinicId, appointment.id, {
      action: "transition",
      status: "in_room",
    })
  }
  return createVisit(clinicId, patientId, {
    providerId,
    appointmentId: appointment?.id ?? null,
  })
}

const takeFocus = (node: HTMLElement | null) => node?.focus()

// States the visit's appointment and ends it, which takes the patient off the
// waiting list.
export function VisitAppointment({
  locale,
  clinicId,
  appointmentId,
  editable,
}: {
  readonly locale: Locale
  readonly clinicId: string
  readonly appointmentId: string
  readonly editable: boolean
}) {
  const queryClient = useQueryClient()
  const query = useQuery({
    queryKey: appointmentKey(clinicId, appointmentId),
    queryFn: ({ signal }) => getAppointment(clinicId, appointmentId, signal),
  })
  const finish = useMutation({
    mutationFn: () =>
      patchAppointment(clinicId, appointmentId, {
        action: "transition",
        status: "done",
      }),
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: ["appointments", clinicId] }),
  })
  const error = finish.error ?? query.error
  const appointment = query.data
  return (
    <div
      lang={locale}
      dir={direction(locale)}
      className="flex flex-wrap items-center justify-between gap-3"
    >
      {appointment === undefined ? null : (
        // Takes the focus once the finish button it replaces has gone.
        <span ref={finish.isSuccess ? takeFocus : undefined} tabIndex={-1}>
          {visitT(locale, "appointment")}{" "}
          <span dir="auto">
            {formatCairoTime(appointment.startsAt, locale)}
          </span>{" "}
          · {calendarT(locale, appointment.status)}
        </span>
      )}
      {error === null ? null : (
        <span role="alert" className="text-danger">
          {translate(
            locale,
            error instanceof ApiError ? error.messageKey : "errors.internal",
          )}
        </span>
      )}
      {editable && appointment?.status === "in_room" ? (
        <Button
          size="big"
          disabled={finish.isPending}
          onClick={() => finish.mutate()}
        >
          {calendarT(locale, "finish")}
        </Button>
      ) : null}
    </div>
  )
}
