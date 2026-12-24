import type { Locale, TranslationKey } from "@clinic-os/i18n"
import { direction, featureTranslator, translate } from "@clinic-os/i18n"
import {
  type Appointment,
  type AppointmentStatus,
  transitionDecision,
} from "@clinic-os/shared/appointments"
import { cairoDate } from "@clinic-os/shared/free-slots"
import { hasPermission, type Role } from "@clinic-os/shared/permissions"
import { Button, Input, Select } from "@clinic-os/ui/controls"
import { Dialog } from "@clinic-os/ui/overlays"
import { ErrorState, Loading } from "@clinic-os/ui/states"
import { useQuery } from "@tanstack/react-query"
import { useState } from "react"
import { Code, LocalDate } from "../../lib/text.tsx"
import {
  NewDayNotice,
  someoneHere,
  useCarryOver,
  useFollowToday,
  useWorkDay,
} from "../../lib/work-day.tsx"
import { useVisitPayments } from "../billing/visit-payment.tsx"
import {
  type DayChoice,
  type DayMembership,
  getAppointmentOptions,
  getBranchDay,
  INITIAL_DAY_CHOICE,
  isPlanningDate,
  withDayChoice,
} from "./api.ts"
import calendarAr from "./calendar/ar.json" with { type: "json" }
import calendarEn from "./calendar/en.json" with { type: "json" }
import arMessages from "./reception/ar.json" with { type: "json" }
import {
  type Booking,
  initialBooking,
  receptionErrorKey,
} from "./reception/booking.ts"
import { DayBoard } from "./reception/day-board.tsx"
import enMessages from "./reception/en.json" with { type: "json" }
import { BookingForm } from "./reception/new-booking.tsx"

export * from "./reception/booking.ts"

const receptionT = featureTranslator(arMessages, enMessages)
const calendarT = featureTranslator(calendarAr, calendarEn)
export type ReceptionKey = keyof typeof arMessages
export type CalendarKey = keyof typeof calendarAr

const RETRY_KEY: CalendarKey = "retry"
// Every status a row can move to; statusActions keeps the valid ones.
const TARGET_STATUSES: readonly AppointmentStatus[] = [
  "confirmed",
  "arrived",
  "in_room",
  "done",
  "no_show",
  "cancelled",
]

export type ReceptionAppointmentsProps = {
  readonly locale: Locale
  readonly membership: DayMembership
  // UTC instant used as "now"; the default date is its Cairo calendar day.
  readonly now: string
}

export function canViewReception(role: Role): boolean {
  return hasPermission(role, "appointments:read")
}

export function canBookAppointments(role: Role): boolean {
  return (
    hasPermission(role, "appointments:write") &&
    hasPermission(role, "patients:read")
  )
}

export function canChangeStatus(role: Role): boolean {
  return hasPermission(role, "appointments:write")
}

// Status moves the server accepts from this status. no_show waits for endsAt.
export function statusActions(
  appointment: Pick<Appointment, "status" | "endsAt">,
  now: string,
): AppointmentStatus[] {
  return TARGET_STATUSES.filter((to) => {
    if (transitionDecision(appointment.status, to) !== "change") return false
    if (to === "no_show") {
      return Date.parse(now) >= Date.parse(appointment.endsAt)
    }
    return true
  })
}

// The whole day of one branch, or of the clinic. The doctor filter is applied
// to the loaded rows, so every page is read once.
export function receptionDayKey(
  clinicId: string,
  query: Pick<ReceptionDayQuery, "date" | "branchId">,
) {
  return [
    "appointments",
    clinicId,
    "day",
    "board",
    query.date,
    query.branchId,
  ] as const
}

export type ReceptionDayQuery = {
  readonly date: string
  readonly branchId: string | null
  readonly providerId: string | null
  readonly page: number
}

export function receptionDayQueryOf(
  choice: DayChoice,
  now: string,
): ReceptionDayQuery {
  return {
    date: choice.date ?? cairoDate(now),
    branchId: choice.branchId,
    providerId: choice.providerId,
    page: choice.page,
  }
}

function byStartsAt(
  a: { readonly startsAt: string },
  b: { readonly startsAt: string },
): number {
  if (a.startsAt === b.startsAt) return 0
  return a.startsAt < b.startsAt ? -1 : 1
}

export function ReceptionAppointments(props: ReceptionAppointmentsProps) {
  // A clinic switch remounts the screen, which resets every choice.
  return <ReceptionScreen key={props.membership.clinicId} {...props} />
}

function ReceptionScreen({
  locale,
  membership,
  now,
}: ReceptionAppointmentsProps) {
  const { clinicId, role } = membership
  const canRead = canViewReception(role)
  const canBook = canBookAppointments(role)
  const canWrite = canChangeStatus(role)
  const canLinkPatient = hasPermission(role, "patients:read")

  const [listChoice, setListChoice] = useState<DayChoice>(INITIAL_DAY_CHOICE)
  // Kept here so closing the dialog does not lose what was chosen.
  const [booking, setBooking] = useState<Booking>(() => initialBooking(now))
  const [bookingOpen, setBookingOpen] = useState(false)
  const [saved, setSaved] = useState<Appointment | null>(null)
  // A phone keeps the filters folded so patients start higher.
  const [filtersOpen, setFiltersOpen] = useState(false)

  const payments = useVisitPayments(locale, clinicId, role)

  const t = (key: ReceptionKey) => receptionT(locale, key)
  const c = (key: CalendarKey) => calendarT(locale, key)
  const base = (key: TranslationKey) => translate(locale, key)

  const optionsQuery = useQuery({
    queryKey: ["appointments", clinicId, "options"],
    queryFn: ({ signal }) => getAppointmentOptions(clinicId, signal),
    enabled: canRead,
  })
  const options = optionsQuery.data?.data

  const work = useWorkDay(now)
  const listQuery = {
    ...receptionDayQueryOf(listChoice, now),
    date: listChoice.date ?? work.day,
  }
  const listValid = isPlanningDate(listQuery.date)
  const dayQuery = useQuery({
    queryKey: receptionDayKey(clinicId, listQuery),
    queryFn: ({ signal }) =>
      getBranchDay(clinicId, listQuery.branchId, listQuery.date, signal),
    enabled: canRead && listValid,
    // The doctor ends visits elsewhere; the board follows.
    refetchInterval: 30_000,
  })

  useFollowToday(
    work,
    now,
    // A list not read yet may hold someone.
    dayQuery.data === undefined || someoneHere(dayQuery.data),
  )
  const checkingYesterday = useCarryOver(work, {
    enabled: canRead && listChoice.date === null,
    queryKey: (date) =>
      receptionDayKey(clinicId, { date, branchId: listQuery.branchId }),
    load: (date, signal) =>
      getBranchDay(clinicId, listQuery.branchId, date, signal),
    here: someoneHere,
  })

  const rows = (dayQuery.data ?? [])
    .filter(
      (row) =>
        listQuery.providerId === null ||
        row.providerId === listQuery.providerId,
    )
    .toSorted(byStartsAt)
  // Said on the folded button, so a narrowed list is never a surprise.
  const narrowed = [
    listChoice.providerId,
    listChoice.branchId,
    listChoice.date,
  ].filter((value) => value !== null).length
  return (
    <div className="space-y-4 text-start" lang={locale} dir={direction(locale)}>
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1
            data-page-title=""
            tabIndex={-1}
            className="text-[1.75rem] font-semibold"
          >
            {t("reception")}
          </h1>
          {listValid ? (
            <p className="text-muted">
              <LocalDate
                locale={locale}
                value={listQuery.date}
                format="calendar"
              />
            </p>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canRead && options !== undefined ? (
            <Button
              variant={narrowed > 0 ? "tonal" : "secondary"}
              className="wide:hidden"
              aria-expanded={filtersOpen}
              aria-controls="reception-filters"
              onClick={() => setFiltersOpen((shown) => !shown)}
            >
              {t("filters")}
              {narrowed > 0 ? <span>({narrowed})</span> : null}
            </Button>
          ) : null}
          {canBook && options !== undefined ? (
            <Dialog
              open={bookingOpen}
              onOpenChange={setBookingOpen}
              title={t("newBooking")}
              description={t("bookingHint")}
              closeLabel={base("ui.close")}
              trigger={
                <Button onClick={() => setSaved(null)}>
                  {t("newBooking")}
                </Button>
              }
            >
              <BookingForm
                locale={locale}
                clinicId={clinicId}
                staffRole={role}
                options={options}
                booking={booking}
                onChange={setBooking}
                onBooked={(appointment) => {
                  setSaved(appointment)
                  setBookingOpen(false)
                }}
              />
            </Dialog>
          ) : null}
        </div>
      </header>

      {canRead && work.behind && listChoice.date === null ? (
        <NewDayNotice locale={locale} onShow={work.moveOn} />
      ) : null}

      {!canRead ? (
        <p role="status">{base("errors.forbidden")}</p>
      ) : (
        <>
          {options === undefined ? null : (
            <div
              id="reception-filters"
              className={`${filtersOpen ? "grid" : "hidden wide:grid"} grid-cols-2 gap-3 sm:grid-cols-3 [&>:last-child]:col-span-2 sm:[&>:last-child]:col-span-1`}
            >
              <Select
                label={t("doctorFilter")}
                chooseLabel={t("allProviders")}
                options={options.providers.map((p) => ({
                  value: p.id,
                  label: p.name,
                }))}
                value={listChoice.providerId ?? ""}
                onChange={(event) =>
                  setListChoice((prev) =>
                    withDayChoice(prev, {
                      providerId:
                        event.target.value === "" ? null : event.target.value,
                    }),
                  )
                }
              />
              <Select
                label={c("branch")}
                chooseLabel={c("allBranches")}
                options={options.branches.map((b) => ({
                  value: b.id,
                  label: b.name,
                }))}
                value={listChoice.branchId ?? ""}
                onChange={(event) =>
                  setListChoice((prev) =>
                    withDayChoice(prev, {
                      branchId:
                        event.target.value === "" ? null : event.target.value,
                    }),
                  )
                }
              />
              <Input
                type="date"
                dir="ltr"
                label={c("date")}
                value={listQuery.date}
                onChange={(event) =>
                  setListChoice((prev) =>
                    withDayChoice(prev, { date: event.target.value }),
                  )
                }
              />
            </div>
          )}

          {saved === null ? null : (
            <p
              role="status"
              className="rounded-lg bg-ok-soft px-4 py-2 text-ok"
            >
              {t("saved")} <Code>{saved.bookingCode}</Code>
            </p>
          )}

          {optionsQuery.isError ? (
            <div role="alert" className="space-y-2">
              <p>{base(receptionErrorKey(optionsQuery.error))}</p>
              <Button
                variant="secondary"
                onClick={() => void optionsQuery.refetch()}
              >
                {c(RETRY_KEY)}
              </Button>
            </div>
          ) : null}

          {!listValid ? (
            <p role="alert">{c("invalidDate")}</p>
          ) : dayQuery.isPending || checkingYesterday ? (
            <Loading label={base("services.loading")} />
          ) : dayQuery.isError ? (
            <ErrorState
              title={t("loadFailed")}
              detail={base(receptionErrorKey(dayQuery.error))}
              retryLabel={c(RETRY_KEY)}
              onRetry={() => void dayQuery.refetch()}
            />
          ) : (
            <DayBoard
              // A new day or branch starts a board of its own, and sends what waits.
              key={`${listQuery.date}|${listQuery.branchId ?? ""}`}
              locale={locale}
              clinicId={clinicId}
              now={now}
              appointments={rows}
              options={options}
              canWrite={canWrite}
              canLinkPatient={canLinkPatient}
              statusesOf={(appointment) => statusActions(appointment, now)}
              doneExtra={payments.doneExtra}
            />
          )}

          {payments.dialog}
        </>
      )}
    </div>
  )
}
