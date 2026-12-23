import type { Locale, TranslationKey } from "@clinic-os/i18n"
import { direction, featureTranslator, translate } from "@clinic-os/i18n"
import type {
  Appointment,
  AppointmentBookingOptions,
  AppointmentStatus,
} from "@clinic-os/shared/appointments"
import { cairoDate } from "@clinic-os/shared/free-slots"
import { hasPermission, type Role } from "@clinic-os/shared/permissions"
import { Button, Input, Select } from "@clinic-os/ui/controls"
import { useQuery } from "@tanstack/react-query"
import { type ReactNode, useState } from "react"
import { formatCairoTime } from "../../lib/client.ts"
import { AllergyBanner } from "../patients/health.tsx"
import calendarAr from "./calendar/ar.json" with { type: "json" }
import calendarEn from "./calendar/en.json" with { type: "json" }
import {
  activeProviderId,
  canShowPatientLink,
  type DayMembership,
  getAppointmentOptions,
  getDayAppointments,
  isPlanningDate,
} from "./doctor-day.tsx"
import arMessages from "./home/ar.json" with { type: "json" }
import enMessages from "./home/en.json" with { type: "json" }

const homeT = featureTranslator(arMessages, enMessages)
const calendarT = featureTranslator(calendarAr, calendarEn)
export type HomeKey = keyof typeof arMessages
export type CalendarKey = keyof typeof calendarAr

const UPCOMING_STATUSES: readonly AppointmentStatus[] = ["booked", "confirmed"]
const WAITING_STATUSES: readonly AppointmentStatus[] = ["arrived", "in_room"]
const COMPLETED_STATUSES: readonly AppointmentStatus[] = ["done"]
// Still open for a visit: these are the candidates for the next appointment.
const NONTERMINAL_STATUSES: readonly AppointmentStatus[] = [
  ...UPCOMING_STATUSES,
  ...WAITING_STATUSES,
]

export type DoctorHomeProps = {
  readonly locale: Locale
  // Null means no signed-in staff session: nothing is requested.
  readonly membership: DayMembership | null
  readonly clinicId: string
  // UTC instant used as "now"; the default date is its Cairo calendar day.
  readonly now: string
}

export type DayCounts = {
  readonly upcoming: number
  readonly waiting: number
  readonly completed: number
}

export function canViewDoctorHome(role: Role): boolean {
  return hasPermission(role, "appointments:read")
}

export function countsOf(
  rows: readonly Pick<Appointment, "status">[],
): DayCounts {
  const count = (statuses: readonly AppointmentStatus[]) =>
    rows.filter((row) => statuses.includes(row.status)).length
  return {
    upcoming: count(UPCOMING_STATUSES),
    waiting: count(WAITING_STATUSES),
    completed: count(COMPLETED_STATUSES),
  }
}

// The earliest open appointment starting at or after now (an instant compare).
export function nextAppointment(
  rows: readonly Appointment[],
  now: string,
): Appointment | null {
  const nowMs = Date.parse(now)
  const candidates = rows
    .filter(
      (row) =>
        NONTERMINAL_STATUSES.includes(row.status) &&
        Date.parse(row.startsAt) >= nowMs,
    )
    .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt))
  return candidates[0] ?? null
}

// The patient already here comes before any later booking, however late it is.
export function patientToSee(
  rows: readonly Appointment[],
  now: string,
): Appointment | null {
  const earliest = (status: AppointmentStatus) =>
    rows
      .filter((row) => row.status === status)
      .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt))[0]
  return (
    earliest("in_room") ?? earliest("arrived") ?? nextAppointment(rows, now)
  )
}

// Every page of the provider's day, read in order on one signal.
export async function loadProviderDay(
  clinicId: string,
  date: string,
  providerId: string,
  signal?: AbortSignal,
): Promise<Appointment[]> {
  const rows: Appointment[] = []
  for (let page = 1; page <= 500; page += 1) {
    const list = await getDayAppointments(
      clinicId,
      { date, branchId: null, providerId, page },
      signal,
    )
    rows.push(...list.data)
    if (list.data.length === 0 || page * list.pageSize >= list.total) break
  }
  return rows
}

export type DoctorHomeViewProps = {
  readonly locale: Locale
  readonly clinicId: string
  readonly phase: "forbidden" | "loading" | "error" | "ready"
  readonly counts: DayCounts | null
  readonly next: Appointment | null
  readonly allergies?: ReactNode
  readonly showPatientLink: boolean
  readonly onRetry: () => void
  readonly controls: ReactNode
}

// Presentational home: counts, next appointment and scoped navigation.
export function DoctorHomeView({
  locale,
  clinicId,
  phase,
  counts,
  next,
  allergies,
  showPatientLink,
  onRetry,
  controls,
}: DoctorHomeViewProps) {
  const t = (key: HomeKey) => homeT(locale, key)
  const c = (key: CalendarKey) => calendarT(locale, key)
  const base = (key: TranslationKey) => translate(locale, key)

  return (
    <div
      className="mx-auto max-w-3xl space-y-6 p-6 text-start"
      lang={locale}
      dir={direction(locale)}
    >
      <h1 className="text-2xl font-semibold text-slate-900">
        {t("doctorHome")}
      </h1>

      <nav className="flex flex-wrap gap-4 text-sm">
        <a className="underline" href={`/app/clinics/${clinicId}/calendar`}>
          {c("calendar")}
        </a>
        {showPatientLink ? (
          <a className="underline" href="/app/patients">
            {t("patients")}
          </a>
        ) : null}
      </nav>

      {controls}

      {phase === "forbidden" ? (
        <p role="status">{base("errors.forbidden")}</p>
      ) : phase === "loading" ? (
        <p role="status">{base("services.loading")}</p>
      ) : phase === "error" ? (
        <div role="alert" className="space-y-2">
          <p>{base("errors.internal")}</p>
          <Button variant="secondary" onClick={onRetry}>
            {c("retry")}
          </Button>
        </div>
      ) : counts === null ? null : (
        <>
          <dl className="grid gap-4 sm:grid-cols-3">
            <div className="rounded-md border border-slate-200 p-4">
              <dt className="text-sm text-slate-600">{t("upcoming")}</dt>
              <dd className="text-2xl font-semibold" dir="ltr">
                {counts.upcoming}
              </dd>
            </div>
            <div className="rounded-md border border-slate-200 p-4">
              <dt className="text-sm text-slate-600">{t("waiting")}</dt>
              <dd className="text-2xl font-semibold" dir="ltr">
                {counts.waiting}
              </dd>
            </div>
            <div className="rounded-md border border-slate-200 p-4">
              <dt className="text-sm text-slate-600">{t("completed")}</dt>
              <dd className="text-2xl font-semibold" dir="ltr">
                {counts.completed}
              </dd>
            </div>
          </dl>

          <section className="space-y-2">
            <h2 className="text-lg font-semibold">{t("next")}</h2>
            {next === null ? (
              <p role="status">{t("noNext")}</p>
            ) : (
              <p>
                <span dir="auto">
                  {formatCairoTime(next.startsAt, locale)}–
                  {formatCairoTime(next.endsAt, locale)}
                </span>{" "}
                {showPatientLink ? (
                  <a
                    className="underline"
                    href={`/app/patients/${next.patientId}`}
                  >
                    {next.patientName}
                  </a>
                ) : (
                  next.patientName
                )}{" "}
                <span dir="ltr">{next.bookingCode}</span>{" "}
                <span>{c(next.status)}</span>
              </p>
            )}
            {next === null ? null : allergies}
          </section>
        </>
      )}
    </div>
  )
}

export function DoctorHome({
  locale,
  membership,
  clinicId,
  now,
}: DoctorHomeProps) {
  const access =
    membership !== null &&
    membership.clinicId === clinicId &&
    canViewDoctorHome(membership.role)
  const [chosenProvider, setChosenProvider] = useState<string | null>(null)
  const [chosenDate, setChosenDate] = useState<string | null>(null)

  const optionsQuery = useQuery({
    queryKey: ["appointments", clinicId, "options"],
    queryFn: ({ signal }) => getAppointmentOptions(clinicId, signal),
    enabled: access,
  })
  const options: AppointmentBookingOptions["data"] | undefined =
    optionsQuery.data?.data
  const providerId =
    options === undefined ? null : activeProviderId(options, chosenProvider)
  const date = chosenDate ?? cairoDate(now)
  const ready = access && providerId !== null && isPlanningDate(date)

  const dayQuery = useQuery({
    queryKey: ["appointments", clinicId, "home", date, providerId],
    queryFn: ({ signal }) => {
      if (providerId === null) throw new Error("No provider")
      return loadProviderDay(clinicId, date, providerId, signal)
    },
    enabled: ready,
  })

  const c = (key: CalendarKey) => calendarT(locale, key)

  let phase: DoctorHomeViewProps["phase"]
  if (!access) phase = "forbidden"
  else if (optionsQuery.isError || dayQuery.isError) phase = "error"
  else if (!ready || dayQuery.isPending) phase = "loading"
  else phase = "ready"

  const rows = dayQuery.data ?? []
  const counts = phase === "ready" ? countsOf(rows) : null
  const next = phase === "ready" ? patientToSee(rows, now) : null

  const controls =
    options === undefined || !access ? null : (
      <div className="grid gap-4 sm:grid-cols-2">
        <Select
          label={c("provider")}
          options={options.providers.map((p) => ({
            value: p.id,
            label: p.name,
          }))}
          value={providerId ?? ""}
          onChange={(event) => setChosenProvider(event.target.value)}
        />
        <Input
          type="date"
          dir="ltr"
          label={c("date")}
          value={date}
          onChange={(event) => setChosenDate(event.target.value)}
        />
      </div>
    )

  return (
    <DoctorHomeView
      locale={locale}
      clinicId={clinicId}
      phase={phase}
      counts={counts}
      next={next}
      allergies={
        next !== null &&
        membership !== null &&
        hasPermission(membership.role, "medical:read") ? (
          <AllergyBanner
            clinicId={clinicId}
            patientId={next.patientId}
            locale={locale}
          />
        ) : null
      }
      showPatientLink={
        membership !== null && canShowPatientLink(membership.role)
      }
      onRetry={() => {
        void optionsQuery.refetch()
        void dayQuery.refetch()
      }}
      controls={controls}
    />
  )
}
