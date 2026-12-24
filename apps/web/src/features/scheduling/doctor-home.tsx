import type { Locale, TranslationKey } from "@clinic-os/i18n"
import { direction, featureTranslator, translate } from "@clinic-os/i18n"
import type {
  Appointment,
  AppointmentBookingOptions,
  AppointmentStatus,
} from "@clinic-os/shared/appointments"
import { hasPermission, type Role } from "@clinic-os/shared/permissions"
import type { Visit } from "@clinic-os/shared/visits"
import { Button, Input, Select } from "@clinic-os/ui/controls"
import { EmptyState, ErrorState, Loading } from "@clinic-os/ui/states"
import { Tag } from "@clinic-os/ui/tag"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { type ReactNode, useState } from "react"
import { Code, LocalDate } from "../../lib/text.tsx"
import {
  NewDayNotice,
  someoneHere,
  useCarryOver,
  useFollowToday,
  useWorkDay,
} from "../../lib/work-day.tsx"
import { HeaderFacts } from "../patients/header-facts.tsx"
import { AllergyBanner } from "../patients/health.tsx"
import { createVisit, listVisits } from "../visits/api.ts"
import {
  canShowPatientLink,
  type DayMembership,
  getAppointmentOptions,
  getDayAppointments,
  isPlanningDate,
  patchAppointment,
} from "./api.ts"
import calendarAr from "./calendar/ar.json" with { type: "json" }
import calendarEn from "./calendar/en.json" with { type: "json" }
import { activeProviderId, dayErrorKey, doctorAction } from "./doctor-day.tsx"
import arMessages from "./home/ar.json" with { type: "json" }
import enMessages from "./home/en.json" with { type: "json" }
import { namesSharedByPatients } from "./reception/day-board.tsx"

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
  // The whole day, for the waiting, later and finished lists.
  readonly rows?: readonly Appointment[] | undefined
  readonly allergies?: ReactNode
  // The one main button for the patient shown, when this user has one.
  readonly action?: ReactNode
  readonly showPatientLink: boolean
  readonly onRetry: () => void
  readonly controls: ReactNode
}

const byStart = (a: Appointment, b: Appointment) =>
  Date.parse(a.startsAt) - Date.parse(b.startsAt)

// Presentational home: the patient to see, then who is waiting and coming.
export function DoctorHomeView({
  locale,
  clinicId,
  phase,
  counts,
  next,
  rows = [],
  allergies,
  action,
  showPatientLink,
  onRetry,
  controls,
}: DoctorHomeViewProps) {
  const t = (key: HomeKey) => homeT(locale, key)
  const c = (key: CalendarKey) => calendarT(locale, key)
  const base = (key: TranslationKey) => translate(locale, key)

  const name = (row: Appointment) =>
    showPatientLink ? (
      <a
        className="inline-flex min-h-11 items-center underline"
        href={`/app/patients/${row.patientId}`}
      >
        {row.patientName}
      </a>
    ) : (
      row.patientName
    )
  const others = rows.filter((row) => row.id !== next?.id).sort(byStart)
  const list = (heading: string, statuses: readonly AppointmentStatus[]) => {
    const found = others.filter((row) => statuses.includes(row.status))
    return found.length === 0 ? null : (
      <section className="space-y-1">
        <h2 className="text-xl font-semibold">
          {heading} <span className="text-muted">{found.length}</span>
        </h2>
        <ul>
          {found.map((row) => (
            <li
              key={row.id}
              className="flex min-h-13 flex-wrap items-center gap-x-3 border-b border-line py-2"
            >
              <span className="font-semibold">
                <LocalDate locale={locale} value={row.startsAt} format="time" />
              </span>
              <span className="min-w-0 flex-1 font-semibold">{name(row)}</span>
              <Tag tone={row.status === "arrived" ? "waiting" : "quiet"}>
                {c(row.status)}
              </Tag>
            </li>
          ))}
        </ul>
      </section>
    )
  }

  return (
    <div className="space-y-5 text-start" lang={locale} dir={direction(locale)}>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h1 className="text-2xl font-semibold wide:text-[1.75rem]">
          {t("doctorHome")}
        </h1>
        <nav className="flex flex-wrap gap-4">
          <a
            className="inline-flex min-h-11 items-center underline"
            href={`/app/clinics/${clinicId}/calendar`}
          >
            {c("calendar")}
          </a>
          {showPatientLink ? (
            <a
              className="inline-flex min-h-11 items-center underline"
              href="/app/patients"
            >
              {t("patients")}
            </a>
          ) : null}
        </nav>
      </div>

      {controls}

      {phase === "forbidden" ? (
        <p role="status">{base("errors.forbidden")}</p>
      ) : phase === "loading" ? (
        <Loading label={base("services.loading")} />
      ) : phase === "error" ? (
        <ErrorState
          title={base("errors.internal")}
          retryLabel={c("retry")}
          onRetry={onRetry}
        />
      ) : counts === null ? null : (
        <>
          <dl className="flex flex-wrap gap-x-5 gap-y-1 text-muted">
            {(["upcoming", "waiting", "completed"] as const).map((key) => (
              <div key={key} className="flex gap-1.5">
                {/* The waiting count includes the patient in the room. */}
                <dt>{t(key === "waiting" ? "here" : key)}</dt>
                <dd className="font-semibold text-ink" dir="ltr">
                  {counts[key]}
                </dd>
              </div>
            ))}
          </dl>

          <div className="grid items-start gap-6 wide:grid-cols-[1.6fr_1fr]">
            <section className="space-y-3 rounded-xl border border-line bg-surface p-4 wide:p-7">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-semibold text-muted">
                  {t(next?.status === "in_room" ? "inRoom" : "next")}
                </h2>
                {next === null ? null : (
                  <Tag tone={next.status === "arrived" ? "waiting" : "quiet"}>
                    {c(next.status)}
                  </Tag>
                )}
              </div>
              {next === null ? (
                <EmptyState
                  title={t("noNext")}
                  detail={t(rows.length === 0 ? "noDayDetail" : "noNextDetail")}
                />
              ) : (
                <>
                  <p className="text-[1.875rem] font-semibold leading-snug">
                    {name(next)}
                  </p>
                  <p className="text-muted">
                    <LocalDate
                      locale={locale}
                      value={next.startsAt}
                      format="time"
                    />
                    {/* The long code only tells two patients of one name apart. */}
                    {namesSharedByPatients(rows).has(next.patientName) ? (
                      <>
                        {" · "}
                        <Code>{next.bookingCode}</Code>
                      </>
                    ) : null}
                  </p>
                  {next.notes ? (
                    <p>
                      <span className="text-muted">{t("note")}: </span>
                      {next.notes}
                    </p>
                  ) : null}
                  {allergies}
                  {action}
                </>
              )}
            </section>
            <div className="space-y-5">
              {list(t("waiting"), WAITING_STATUSES)}
              {list(t("later"), UPCOMING_STATUSES)}
              {list(t("completed"), COMPLETED_STATUSES)}
            </div>
          </div>
        </>
      )}
    </div>
  )
}

// Brings the patient in when they have only arrived, then returns the visit of
// this appointment, starting one if there is none yet.
export async function openVisitFor(
  clinicId: string,
  appointment: Pick<Appointment, "id" | "patientId" | "providerId" | "status">,
): Promise<Visit> {
  if (appointment.status === "arrived") {
    await patchAppointment(clinicId, appointment.id, {
      action: "transition",
      status: "in_room",
    })
  }
  const { patientId } = appointment
  const visits = await listVisits(clinicId, patientId, { page: 1 })
  return (
    visits.data.find((visit) => visit.appointmentId === appointment.id) ??
    createVisit(clinicId, patientId, {
      providerId: appointment.providerId,
      appointmentId: appointment.id,
    })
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
  const work = useWorkDay(now)
  const date = chosenDate ?? work.day
  const ready = access && providerId !== null && isPlanningDate(date)

  const dayKey = (day: string) =>
    ["appointments", clinicId, "home", day, providerId] as const
  const dayQuery = useQuery({
    queryKey: dayKey(date),
    queryFn: ({ signal }) => {
      if (providerId === null) throw new Error("No provider")
      return loadProviderDay(clinicId, date, providerId, signal)
    },
    enabled: ready,
    // Arrivals show without leaving the page.
    refetchInterval: 30_000,
  })

  useFollowToday(
    work,
    now,
    // A list not read yet may hold someone.
    dayQuery.data === undefined || someoneHere(dayQuery.data),
  )
  const checkingYesterday = useCarryOver(work, {
    enabled: access && providerId !== null && chosenDate === null,
    queryKey: dayKey,
    load: (day, signal) =>
      loadProviderDay(clinicId, day, providerId ?? "", signal),
    here: someoneHere,
  })

  const c = (key: CalendarKey) => calendarT(locale, key)

  let phase: DoctorHomeViewProps["phase"]
  if (!access) phase = "forbidden"
  // A failed refresh keeps the day that is already on screen.
  else if (
    (optionsQuery.isError && optionsQuery.data === undefined) ||
    (dayQuery.isError && dayQuery.data === undefined)
  )
    phase = "error"
  else if (!ready || dayQuery.isPending || checkingYesterday) phase = "loading"
  else phase = "ready"

  const queryClient = useQueryClient()
  const open = useMutation({
    mutationFn: (appointment: Appointment) =>
      openVisitFor(clinicId, appointment),
    onSuccess: (visit, appointment) => {
      window.location.assign(
        `/app/patients/${encodeURIComponent(appointment.patientId)}/visits/${encodeURIComponent(visit.id)}`,
      )
    },
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: ["appointments", clinicId] }),
  })

  const rows = dayQuery.data ?? []
  const counts = phase === "ready" ? countsOf(rows) : null
  const next = phase === "ready" ? patientToSee(rows, now) : null

  const controls =
    options === undefined || !access ? null : (
      <div className="grid grid-cols-2 gap-3 wide:max-w-md">
        {work.behind && chosenDate === null ? (
          <div className="col-span-2">
            <NewDayNotice locale={locale} onShow={work.moveOn} />
          </div>
        ) : null}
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

  // Only the doctor of this appointment gets a step to take.
  const selfProviderId = options?.providers.find((p) => p.isSelf)?.id ?? null
  const step =
    next === null || membership === null
      ? null
      : doctorAction(next, selfProviderId, membership.role)

  return (
    <DoctorHomeView
      locale={locale}
      clinicId={clinicId}
      phase={phase}
      counts={counts}
      next={next}
      rows={rows}
      allergies={
        next !== null ? (
          <div className="space-y-2">
            <AllergyBanner
              clinicId={clinicId}
              patientId={next.patientId}
              locale={locale}
              membership={membership}
            />
            <HeaderFacts
              locale={locale}
              clinicId={clinicId}
              patientId={next.patientId}
              membership={
                membership === null ? null : { ...membership, clinicName: "" }
              }
            />
          </div>
        ) : null
      }
      action={
        next === null || step === null ? null : (
          <div className="space-y-2">
            <Button
              size="big"
              className="max-wide:w-full"
              disabled={open.isPending}
              onClick={() => open.mutate(next)}
            >
              {step.status === "in_room"
                ? c("enterRoom")
                : homeT(locale, "back")}
            </Button>
            {open.isError ? (
              <p role="alert" className="text-danger">
                {translate(locale, dayErrorKey(open.error))}
              </p>
            ) : null}
          </div>
        )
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
