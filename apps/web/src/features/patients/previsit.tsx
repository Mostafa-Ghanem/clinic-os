import type { Locale } from "@clinic-os/i18n"
import { direction, featureTranslator } from "@clinic-os/i18n"
import type { Appointment } from "@clinic-os/shared/appointments"
import { hasPermission } from "@clinic-os/shared/permissions"
import {
  type PrevisitForm,
  previsitFormSchema,
} from "@clinic-os/shared/previsit"
import { ErrorState } from "@clinic-os/ui/states"
import { Tag } from "@clinic-os/ui/tag"
import { useQuery } from "@tanstack/react-query"
import type { StaffMembership } from "../../clinic-session.tsx"
import { ApiError, apiRequest } from "../../lib/client.ts"
import { Code, LocalDate } from "../../lib/text.tsx"
import calendarArMessages from "../scheduling/calendar/ar.json" with {
  type: "json",
}
import calendarEnMessages from "../scheduling/calendar/en.json" with {
  type: "json",
}
import { getPatientToday, patientTodayKey } from "../visits/appointment.tsx"
import arMessages from "./previsit/ar.json" with { type: "json" }
import enMessages from "./previsit/en.json" with { type: "json" }

const previsitT = featureTranslator(arMessages, enMessages)
const calendarT = featureTranslator(calendarArMessages, calendarEnMessages)
type Key = keyof typeof arMessages

const MEDICAL_FIELDS = [
  "complaint",
  "allergies",
  "chronicConditions",
  "medications",
] as const

export const previsitKey = (clinicId: string, appointmentId: string) =>
  ["previsit", clinicId, appointmentId] as const

// Null means this appointment has no form, which is the usual case.
export async function getPrevisitForm(
  clinicId: string,
  appointmentId: string,
  signal?: AbortSignal,
): Promise<PrevisitForm | null> {
  try {
    return await apiRequest(
      `/v1/clinics/${encodeURIComponent(clinicId)}/appointments/${encodeURIComponent(appointmentId)}/previsit-form`,
      {
        parse: (input: unknown) =>
          previsitFormSchema.parse((input as { data: unknown }).data),
      },
      { signal },
    )
  } catch (error: unknown) {
    if (error instanceof ApiError && error.status === 404) return null
    throw error
  }
}

type AnswersProps = {
  readonly locale: Locale
  readonly clinicId: string
  readonly appointmentId: string
  readonly membership: StaffMembership
}

// The patient's own words, shown and never copied into the record from here.
export function PrevisitAnswers({
  locale,
  clinicId,
  appointmentId,
  membership,
}: AnswersProps) {
  const t = (key: Key) => previsitT(locale, key)
  const allowed =
    membership.clinicId === clinicId &&
    hasPermission(membership.role, "patients:read")
  const query = useQuery({
    queryKey: previsitKey(clinicId, appointmentId),
    queryFn: ({ signal }) => getPrevisitForm(clinicId, appointmentId, signal),
    enabled: allowed,
  })

  if (!allowed) return null
  if (query.isError) {
    return (
      <ErrorState
        title={t("failed")}
        retryLabel={t("retry")}
        onRetry={() => void query.refetch()}
      />
    )
  }
  const form = query.data
  if (form === null || form === undefined) return null
  const answered =
    form.status !== "issued" && form.status !== "revoked" && form.submittedAt

  return (
    <section
      lang={locale}
      dir={direction(locale)}
      className="space-y-2 rounded-xl border border-dashed border-field bg-surface p-4 text-start"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">{t("title")}</h2>
        <Tag>{t(form.status)}</Tag>
      </div>
      {!answered ? null : !hasPermission(membership.role, "medical:read") ? (
        <p>{t("restricted")}</p>
      ) : form.medical === null ? null : (
        <>
          <p className="text-sm font-semibold text-warn">
            {t("writtenByPatient")}
          </p>
          <dl className="space-y-1">
            {MEDICAL_FIELDS.map((field) => (
              <div key={field}>
                <dt className="text-sm text-muted">{t(field)}</dt>
                <dd className="whitespace-pre-line break-words">
                  {form.medical?.[field] ?? (
                    <span className="text-muted">{t("leftBlank")}</span>
                  )}
                </dd>
              </div>
            ))}
          </dl>
        </>
      )}
    </section>
  )
}

// The code is kept here so that a quoted one can still be found.
export function TodayBookings({
  locale,
  rows,
}: {
  readonly locale: Locale
  readonly rows: readonly Appointment[]
}) {
  return (
    <section
      lang={locale}
      dir={direction(locale)}
      aria-labelledby="today-bookings"
      className="space-y-2 text-start"
    >
      <h2 id="today-bookings" className="text-xl font-semibold">
        {previsitT(locale, "todayBookings")}
      </h2>
      <ul className="space-y-1">
        {rows.map((row) => (
          <li key={row.id} className="flex flex-wrap items-center gap-x-3">
            <LocalDate locale={locale} value={row.startsAt} format="time" />
            <Tag tone="quiet">{calendarT(locale, row.status)}</Tag>
            <span className="text-muted">
              {previsitT(locale, "bookingCode")}: <Code>{row.bookingCode}</Code>
            </span>
          </li>
        ))}
      </ul>
    </section>
  )
}

// Today's appointments and their answers, on the patient's page.
export function TodayPrevisit({
  locale,
  clinicId,
  patientId,
  membership,
}: {
  readonly locale: Locale
  readonly clinicId: string
  readonly patientId: string
  readonly membership: StaffMembership
}) {
  const today = useQuery({
    queryKey: patientTodayKey(clinicId, patientId),
    queryFn: ({ signal }) => getPatientToday(clinicId, patientId, signal),
    enabled:
      membership.clinicId === clinicId &&
      hasPermission(membership.role, "appointments:read"),
  })
  const rows = today.data?.filter((row) => row.status !== "cancelled") ?? []
  return (
    <>
      {rows.length === 0 ? null : <TodayBookings locale={locale} rows={rows} />}
      {rows.map((row) => (
        <PrevisitAnswers
          key={row.id}
          locale={locale}
          clinicId={clinicId}
          appointmentId={row.id}
          membership={membership}
        />
      ))}
    </>
  )
}
