import type { Locale, TranslationKey } from "@clinic-os/i18n"
import { direction, featureTranslator, translate } from "@clinic-os/i18n"
import {
  type Appointment,
  type AppointmentBookingOptions,
  type AppointmentList,
  type AppointmentSlots,
  type AppointmentStatus,
  appointmentListSchema,
  appointmentSchema,
  appointmentSlotsSchema,
  transitionDecision,
} from "@clinic-os/shared/appointments"
import { cairoDate } from "@clinic-os/shared/free-slots"
import { type Patient, patientListSchema } from "@clinic-os/shared/patients"
import { hasPermission, type Role } from "@clinic-os/shared/permissions"
import { Button, Input, Select } from "@clinic-os/ui/controls"
import {
  type QueryClient,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query"
import { type FormEvent, useRef, useState } from "react"
import {
  ApiError,
  apiRequest,
  formatCairoTime,
  type ResponseSchema,
} from "../../lib/client.ts"
import { Code } from "../../lib/text.tsx"
import { ConfirmCancel } from "../confirm-cancel.tsx"
import calendarAr from "./calendar/ar.json" with { type: "json" }
import calendarEn from "./calendar/en.json" with { type: "json" }
import {
  type DayChoice,
  type DayMembership,
  getAppointmentOptions,
  INITIAL_DAY_CHOICE,
  isPlanningDate,
  patchAppointment,
  withDayChoice,
} from "./doctor-day.tsx"
import arMessages from "./reception/ar.json" with { type: "json" }
import enMessages from "./reception/en.json" with { type: "json" }
import { NotesAction, RescheduleAction, rescheduleT } from "./reschedule.tsx"

const receptionT = featureTranslator(arMessages, enMessages)
const calendarT = featureTranslator(calendarAr, calendarEn)
export type ReceptionKey = keyof typeof arMessages
export type CalendarKey = keyof typeof calendarAr

const PAGE_SIZE = 20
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

export type BookingSource = "phone" | "walk_in"
export type PatientSummary = Pick<Patient, "id" | "fullName" | "phoneE164">
export type Slot = AppointmentSlots["data"][number]

// Everything the reception form has chosen. Any scope change clears the slot.
export type Booking = {
  readonly source: BookingSource
  readonly patient: PatientSummary | null
  readonly date: string
  readonly branchId: string | null
  readonly providerId: string | null
  readonly serviceId: string | null
  readonly startsAt: string | null
}

export type AppointmentBookingRequest = {
  readonly patientId: string
  readonly branchId: string
  readonly providerId: string
  readonly serviceId: string
  readonly startsAt: string
  readonly source: BookingSource
}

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

export function initialBooking(now: string): Booking {
  return {
    source: "phone",
    patient: null,
    date: cairoDate(now),
    branchId: null,
    providerId: null,
    serviceId: null,
    startsAt: null,
  }
}

export function withBookingSource(
  current: Booking,
  source: BookingSource,
): Booking {
  return { ...current, source }
}

export function withBookingPatient(
  current: Booking,
  patient: PatientSummary | null,
): Booking {
  return { ...current, patient }
}

export function withBookingSlot(current: Booking, startsAt: string): Booking {
  return { ...current, startsAt }
}

// Date, branch, provider or service changed: the offered slot is no longer valid.
export function withBookingScope(
  current: Booking,
  change:
    | { readonly date: string }
    | { readonly branchId: string | null }
    | { readonly providerId: string | null }
    | { readonly serviceId: string | null },
): Booking {
  return { ...current, ...change, startsAt: null }
}

// A 409 keeps the patient, source and scope, and drops only the slot.
export function afterSlotConflict(current: Booking): Booking {
  return { ...current, startsAt: null }
}

// After a confirmed booking the next one starts with no patient or slot.
export function afterBooked(current: Booking): Booking {
  return { ...current, patient: null, startsAt: null }
}

// Null unless every field is chosen and the slot is one the server offered.
export function bookingRequest(
  booking: Booking,
  offered: readonly Slot[],
): AppointmentBookingRequest | null {
  const { patient, branchId, providerId, serviceId, startsAt, source } = booking
  if (
    patient === null ||
    branchId === null ||
    providerId === null ||
    serviceId === null ||
    startsAt === null
  ) {
    return null
  }
  if (!offered.some((slot) => slot.startsAt === startsAt)) return null
  return {
    patientId: patient.id,
    branchId,
    providerId,
    serviceId,
    startsAt,
    source,
  }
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

export function receptionDayKey(clinicId: string, query: ReceptionDayQuery) {
  return [
    "appointments",
    clinicId,
    "day",
    query.date,
    query.branchId,
    query.providerId,
    query.page,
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

const clinicPath = (clinicId: string) =>
  `/v1/clinics/${encodeURIComponent(clinicId)}`

function dataEnvelope<T>(schema: ResponseSchema<T>): ResponseSchema<T> {
  return {
    parse(input: unknown): T {
      if (
        typeof input !== "object" ||
        input === null ||
        Object.keys(input).length !== 1 ||
        !("data" in input)
      ) {
        throw new TypeError("Invalid appointment envelope")
      }
      return schema.parse(input.data)
    },
  }
}

export function getReceptionDay(
  clinicId: string,
  query: ReceptionDayQuery,
  signal?: AbortSignal,
): Promise<AppointmentList> {
  const params = new URLSearchParams({
    date: query.date,
    page: String(query.page),
    pageSize: String(PAGE_SIZE),
  })
  if (query.branchId !== null) params.set("branchId", query.branchId)
  if (query.providerId !== null) params.set("providerId", query.providerId)
  return apiRequest(
    `${clinicPath(clinicId)}/appointments?${params.toString()}`,
    appointmentListSchema,
    { signal },
  )
}

export function getOfferedSlots(
  clinicId: string,
  scope: {
    readonly date: string
    readonly branchId: string
    readonly providerId: string
    readonly serviceId: string
  },
  signal?: AbortSignal,
): Promise<AppointmentSlots> {
  const params = new URLSearchParams({
    date: scope.date,
    branchId: scope.branchId,
    providerId: scope.providerId,
    serviceId: scope.serviceId,
  })
  return apiRequest(
    `${clinicPath(clinicId)}/appointment-slots?${params.toString()}`,
    appointmentSlotsSchema,
    { signal },
  )
}

export function searchPatients(
  clinicId: string,
  q: string,
  signal?: AbortSignal,
) {
  const params = new URLSearchParams({
    q,
    page: "1",
    pageSize: String(PAGE_SIZE),
  })
  return apiRequest(
    `${clinicPath(clinicId)}/patients?${params.toString()}`,
    patientListSchema,
    { signal },
  )
}

export function createAppointment(
  clinicId: string,
  body: AppointmentBookingRequest,
): Promise<Appointment> {
  return apiRequest(
    `${clinicPath(clinicId)}/appointments`,
    dataEnvelope(appointmentSchema),
    { method: "POST", body },
  )
}

// More matches than the page shows: the user must narrow the search.
export function hasMoreMatches(total: number, shown: number): boolean {
  return total > shown
}

export function receptionErrorKey(error: unknown): TranslationKey {
  return error instanceof ApiError ? error.messageKey : "errors.internal"
}

function serviceName(
  service: AppointmentBookingOptions["data"]["services"][number],
  locale: Locale,
): string {
  return locale === "en" ? (service.nameEn ?? service.nameAr) : service.nameAr
}

function byStartsAt(
  a: { readonly startsAt: string },
  b: { readonly startsAt: string },
): number {
  if (a.startsAt === b.startsAt) return 0
  return a.startsAt < b.startsAt ? -1 : 1
}

// Buttons name the action; the status column names the state.
function actionLabel(to: AppointmentStatus, locale: Locale): string {
  if (to === "confirmed") return receptionT(locale, "confirmAction")
  if (to === "arrived") return receptionT(locale, "arrivedAction")
  if (to === "no_show") return receptionT(locale, "noShowAction")
  if (to === "in_room") return calendarT(locale, "enterRoom")
  if (to === "done") return calendarT(locale, "finish")
  return receptionT(locale, "cancelAction")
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
  const queryClient: QueryClient = useQueryClient()
  const { clinicId, role } = membership
  const canRead = canViewReception(role)
  const canBook = canBookAppointments(role)
  const canWrite = canChangeStatus(role)
  const canLinkPatient = hasPermission(role, "patients:read")

  const [listChoice, setListChoice] = useState<DayChoice>(INITIAL_DAY_CHOICE)
  const [booking, setBooking] = useState<Booking>(() => initialBooking(now))
  const [draft, setDraft] = useState("")
  const [search, setSearch] = useState<string | null>(null)
  const [saved, setSaved] = useState<Appointment | null>(null)
  const [conflict, setConflict] = useState(false)
  const inFlight = useRef(false)

  const t = (key: ReceptionKey) => receptionT(locale, key)
  const c = (key: CalendarKey) => calendarT(locale, key)
  const base = (key: TranslationKey) => translate(locale, key)

  const optionsQuery = useQuery({
    queryKey: ["appointments", clinicId, "options"],
    queryFn: ({ signal }) => getAppointmentOptions(clinicId, signal),
    enabled: canRead,
  })
  const options = optionsQuery.data?.data

  const listQuery = receptionDayQueryOf(listChoice, now)
  const listValid = isPlanningDate(listQuery.date)
  const dayQuery = useQuery({
    queryKey: receptionDayKey(clinicId, listQuery),
    queryFn: ({ signal }) => getReceptionDay(clinicId, listQuery, signal),
    enabled: canRead && listValid,
  })

  const slotScope =
    booking.branchId !== null &&
    booking.providerId !== null &&
    booking.serviceId !== null &&
    isPlanningDate(booking.date)
      ? {
          date: booking.date,
          branchId: booking.branchId,
          providerId: booking.providerId,
          serviceId: booking.serviceId,
        }
      : null
  const slotsQuery = useQuery({
    queryKey: [
      "appointments",
      clinicId,
      "slots",
      booking.date,
      booking.branchId,
      booking.providerId,
      booking.serviceId,
    ],
    queryFn: ({ signal }) => {
      if (slotScope === null) throw new Error("No slot scope")
      return getOfferedSlots(clinicId, slotScope, signal)
    },
    enabled: canBook && slotScope !== null,
  })
  const offered = slotsQuery.data?.data.toSorted(byStartsAt) ?? []

  const searchQuery = useQuery({
    queryKey: ["patients", clinicId, "search", search],
    queryFn: ({ signal }) => {
      if (search === null) throw new Error("No search")
      return searchPatients(clinicId, search, signal)
    },
    enabled: canBook && search !== null,
  })

  const book = useMutation({
    mutationFn: (body: AppointmentBookingRequest) =>
      createAppointment(clinicId, body),
    onMutate: () => {
      setSaved(null)
      setConflict(false)
    },
    onSuccess: (appointment) => {
      setSaved(appointment)
      setBooking(afterBooked)
      void queryClient.invalidateQueries({
        queryKey: ["appointments", clinicId, "day"],
      })
      void queryClient.invalidateQueries({
        queryKey: ["appointments", clinicId, "slots"],
      })
    },
    onError: (error) => {
      if (error instanceof ApiError && error.status === 409) {
        setConflict(true)
        setBooking(afterSlotConflict)
        void queryClient.invalidateQueries({
          queryKey: ["appointments", clinicId, "slots"],
        })
      }
    },
    onSettled: () => {
      inFlight.current = false
    },
  })

  const act = useMutation({
    mutationFn: (variables: {
      readonly id: string
      readonly status: AppointmentStatus
    }) =>
      patchAppointment(clinicId, variables.id, {
        action: "transition",
        status: variables.status,
      }),
    onSuccess: () =>
      queryClient.invalidateQueries({
        queryKey: ["appointments", clinicId, "day"],
      }),
  })

  function submitSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const q = draft.trim()
    if (q !== "") setSearch(q)
  }

  function submitBooking(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const body = bookingRequest(booking, offered)
    if (body === null || inFlight.current) return
    inFlight.current = true
    book.mutate(body)
  }

  const page = listChoice.page
  const rows = dayQuery.data?.data.toSorted(byStartsAt) ?? []
  const total = dayQuery.data?.total ?? 0
  const bookingReady = bookingRequest(booking, offered) !== null
  const matches = searchQuery.data?.data ?? []

  return (
    <div
      className="mx-auto max-w-4xl space-y-6 p-6 text-start"
      lang={locale}
      dir={direction(locale)}
    >
      <h1 className="text-2xl font-semibold text-slate-900">
        {t("reception")}
      </h1>

      {!canRead ? (
        <p role="status">{base("errors.forbidden")}</p>
      ) : (
        <>
          {options === undefined ? null : (
            <div className="grid gap-4 sm:grid-cols-3">
              <Select
                label={c("provider")}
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
          ) : dayQuery.isPending ? (
            <p role="status">{base("services.loading")}</p>
          ) : dayQuery.isError ? (
            <div role="alert" className="space-y-2">
              <p>{base(receptionErrorKey(dayQuery.error))}</p>
              <Button
                variant="secondary"
                onClick={() => void dayQuery.refetch()}
              >
                {c(RETRY_KEY)}
              </Button>
            </div>
          ) : rows.length === 0 ? (
            <p role="status">{base("ui.noRows")}</p>
          ) : (
            <table className="old-rows w-full border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-200">
                  <th scope="col" className="py-2 text-start font-medium">
                    {c("time")}
                  </th>
                  <th scope="col" className="py-2 text-start font-medium">
                    {c("patient")}
                  </th>
                  <th scope="col" className="py-2 text-start font-medium">
                    {t("bookingCode")}
                  </th>
                  <th scope="col" className="py-2 text-start font-medium">
                    {c("status")}
                  </th>
                  {canWrite ? (
                    <th scope="col" className="py-2 text-start font-medium">
                      {t("actions")}
                    </th>
                  ) : null}
                </tr>
              </thead>
              <tbody>
                {rows.map((appointment) => {
                  const actions = canWrite
                    ? statusActions(appointment, now)
                    : []
                  const pending =
                    act.isPending && act.variables?.id === appointment.id
                  return (
                    <tr
                      key={appointment.id}
                      className="border-b border-slate-100"
                    >
                      <td className="py-2" dir="auto">
                        {formatCairoTime(appointment.startsAt, locale)}–
                        {formatCairoTime(appointment.endsAt, locale)}
                      </td>
                      <td className="py-2">
                        {canLinkPatient ? (
                          <a
                            className="underline"
                            href={`/reception/patients/${appointment.patientId}`}
                          >
                            {appointment.patientName}
                          </a>
                        ) : (
                          appointment.patientName
                        )}
                      </td>
                      <td className="py-2" dir="ltr">
                        {appointment.bookingCode}
                      </td>
                      <td className="py-2">{c(appointment.status)}</td>
                      {canWrite ? (
                        <td className="space-x-2 py-2 space-x-reverse">
                          {actions.map((status) => {
                            const change = () =>
                              act.mutate({ id: appointment.id, status })
                            return status === "cancelled" ? (
                              <ConfirmCancel
                                key={status}
                                triggerLabel={actionLabel(status, locale)}
                                title={t("cancelTitle")}
                                description={`${appointment.patientName} · ${formatCairoTime(appointment.startsAt, locale)} · ${t("cancelWarning")}`}
                                confirmLabel={t("cancelYes")}
                                keepLabel={t("cancelNo")}
                                disabled={pending}
                                onConfirm={change}
                              />
                            ) : (
                              <Button
                                key={status}
                                variant="secondary"
                                disabled={pending}
                                onClick={change}
                              >
                                {actionLabel(status, locale)}
                              </Button>
                            )
                          })}
                          <RescheduleAction
                            locale={locale}
                            clinicId={clinicId}
                            appointment={appointment}
                          />
                          <NotesAction
                            locale={locale}
                            clinicId={clinicId}
                            appointment={appointment}
                          />
                        </td>
                      ) : null}
                    </tr>
                  )
                })}
              </tbody>
            </table>
          )}

          {act.isError ? (
            <p role="alert" className="text-sm text-red-700">
              {base(receptionErrorKey(act.error))}
            </p>
          ) : null}

          {!listValid || dayQuery.data === undefined ? null : (
            <nav className="flex items-center justify-between gap-2">
              <Button
                variant="secondary"
                disabled={page <= 1}
                onClick={() =>
                  setListChoice((prev) =>
                    withDayChoice(prev, { page: page - 1 }),
                  )
                }
              >
                {base("services.previous")}
              </Button>
              <Button
                variant="secondary"
                disabled={page * PAGE_SIZE >= total}
                onClick={() =>
                  setListChoice((prev) =>
                    withDayChoice(prev, { page: page + 1 }),
                  )
                }
              >
                {base("services.next")}
              </Button>
            </nav>
          )}

          {canBook && options !== undefined ? (
            <section
              aria-labelledby="reception-booking"
              className="space-y-4 border-t border-slate-200 pt-6"
            >
              <h2 id="reception-booking" className="text-lg font-semibold">
                {t("newBooking")}
              </h2>

              <form
                onSubmit={submitSearch}
                className="flex flex-wrap items-end gap-2"
              >
                <div className="min-w-0 flex-1">
                  <Input
                    type="search"
                    label={t("search")}
                    value={draft}
                    onChange={(event) => setDraft(event.target.value)}
                  />
                </div>
                <Button type="submit" variant="secondary">
                  {t("searchPatients")}
                </Button>
              </form>

              {search === null ? null : searchQuery.isPending ? (
                <p role="status">{base("services.loading")}</p>
              ) : searchQuery.isError ? (
                <div role="alert" className="space-y-2">
                  <p>{base(receptionErrorKey(searchQuery.error))}</p>
                  <Button
                    variant="secondary"
                    onClick={() => void searchQuery.refetch()}
                  >
                    {c(RETRY_KEY)}
                  </Button>
                </div>
              ) : matches.length === 0 ? (
                <div className="space-y-2">
                  <p role="status">{t("noPatients")}</p>
                  <a className="underline" href="/reception/patients">
                    {t("addPatient")}
                  </a>
                </div>
              ) : (
                <ul className="space-y-2">
                  {matches.map((patient) => (
                    <li
                      key={patient.id}
                      className="flex items-center justify-between gap-2"
                    >
                      <span>
                        {patient.fullName}{" "}
                        <Code>{patient.phoneE164 ?? ""}</Code>
                      </span>
                      <Button
                        variant="secondary"
                        onClick={() =>
                          setBooking((prev) =>
                            withBookingPatient(prev, {
                              id: patient.id,
                              fullName: patient.fullName,
                              phoneE164: patient.phoneE164,
                            }),
                          )
                        }
                      >
                        {t("selectPatient")}
                      </Button>
                    </li>
                  ))}
                </ul>
              )}

              {search !== null &&
              hasMoreMatches(searchQuery.data?.total ?? 0, matches.length) ? (
                <p role="status" className="text-sm">
                  {rescheduleT(locale, "moreMatches")}
                </p>
              ) : null}

              {conflict ? (
                <p role="alert" className="text-sm text-red-700">
                  {t("slotTaken")}
                </p>
              ) : null}
              {book.isError && !conflict ? (
                <p role="alert" className="text-sm text-red-700">
                  {base(receptionErrorKey(book.error))}
                </p>
              ) : null}
              {saved === null ? null : (
                <p role="status">
                  {t("saved")}{" "}
                  <span dir="ltr" className="font-mono">
                    {saved.bookingCode}
                  </span>
                </p>
              )}

              <form
                onSubmit={submitBooking}
                className="grid gap-4 sm:grid-cols-2"
              >
                <Select
                  label={t("source")}
                  options={[
                    { value: "phone", label: t("bookPhone") },
                    { value: "walk_in", label: t("walkIn") },
                  ]}
                  value={booking.source}
                  onChange={(event) =>
                    setBooking((prev) =>
                      withBookingSource(
                        prev,
                        event.target.value === "walk_in" ? "walk_in" : "phone",
                      ),
                    )
                  }
                />
                <div className="space-y-1">
                  <p>
                    {t("selectedPatient")}:{" "}
                    {booking.patient === null ? (
                      base("ui.choose")
                    ) : (
                      <>
                        {booking.patient.fullName}{" "}
                        <Code>{booking.patient.phoneE164 ?? ""}</Code>
                      </>
                    )}
                  </p>
                  {booking.patient === null ? null : (
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={() =>
                        setBooking((prev) => withBookingPatient(prev, null))
                      }
                    >
                      {t("clearPatient")}
                    </Button>
                  )}
                </div>
                <Select
                  label={c("branch")}
                  chooseLabel={base("ui.choose")}
                  options={options.branches.map((b) => ({
                    value: b.id,
                    label: b.name,
                  }))}
                  value={booking.branchId ?? ""}
                  onChange={(event) =>
                    setBooking((prev) =>
                      withBookingScope(prev, {
                        branchId:
                          event.target.value === "" ? null : event.target.value,
                      }),
                    )
                  }
                />
                <Select
                  label={c("provider")}
                  chooseLabel={base("ui.choose")}
                  options={options.providers.map((p) => ({
                    value: p.id,
                    label: p.name,
                  }))}
                  value={booking.providerId ?? ""}
                  onChange={(event) =>
                    setBooking((prev) =>
                      withBookingScope(prev, {
                        providerId:
                          event.target.value === "" ? null : event.target.value,
                      }),
                    )
                  }
                />
                <Select
                  label={t("service")}
                  chooseLabel={base("ui.choose")}
                  options={options.services.map((s) => ({
                    value: s.id,
                    label: serviceName(s, locale),
                  }))}
                  value={booking.serviceId ?? ""}
                  onChange={(event) =>
                    setBooking((prev) =>
                      withBookingScope(prev, {
                        serviceId:
                          event.target.value === "" ? null : event.target.value,
                      }),
                    )
                  }
                />
                <Input
                  type="date"
                  dir="ltr"
                  label={c("date")}
                  value={booking.date}
                  onChange={(event) =>
                    setBooking((prev) =>
                      withBookingScope(prev, { date: event.target.value }),
                    )
                  }
                />
                <div className="sm:col-span-2">
                  {slotsQuery.isPending && slotScope !== null ? (
                    <p role="status">{base("services.loading")}</p>
                  ) : slotScope !== null && offered.length === 0 ? (
                    <p role="status">{t("noSlots")}</p>
                  ) : (
                    <Select
                      label={t("slot")}
                      chooseLabel={base("ui.choose")}
                      disabled={offered.length === 0}
                      options={offered.map((slot) => ({
                        value: slot.startsAt,
                        label: `${formatCairoTime(slot.startsAt, locale)}–${formatCairoTime(slot.endsAt, locale)}`,
                      }))}
                      value={booking.startsAt ?? ""}
                      onChange={(event) =>
                        setBooking((prev) =>
                          event.target.value === ""
                            ? { ...prev, startsAt: null }
                            : withBookingSlot(prev, event.target.value),
                        )
                      }
                    />
                  )}
                </div>
                <div className="sm:col-span-2">
                  <Button
                    type="submit"
                    disabled={!bookingReady || book.isPending}
                  >
                    {t("book")}
                  </Button>
                </div>
              </form>
            </section>
          ) : null}
        </>
      )}
    </div>
  )
}
