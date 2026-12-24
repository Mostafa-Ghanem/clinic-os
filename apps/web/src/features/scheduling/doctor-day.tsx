import type { Locale, TranslationKey } from "@clinic-os/i18n"
import { direction, featureTranslator, translate } from "@clinic-os/i18n"
import {
  type Appointment,
  type AppointmentBookingOptions,
  type AppointmentList,
  type AppointmentPatch,
  type AppointmentStatus,
  appointmentBookingOptionsSchema,
  appointmentCalendarQuerySchema,
  appointmentListSchema,
  appointmentSchema,
  transitionDecision,
} from "@clinic-os/shared/appointments"
import { cairoDate } from "@clinic-os/shared/free-slots"
import { hasPermission, type Role } from "@clinic-os/shared/permissions"
import { Button, Input, Select } from "@clinic-os/ui/controls"
import {
  type QueryClient,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query"
import { useState } from "react"
import {
  ApiError,
  apiRequest,
  formatCairoTime,
  type ResponseSchema,
} from "../../lib/client.ts"
import arMessages from "./calendar/ar.json" with { type: "json" }
import enMessages from "./calendar/en.json" with { type: "json" }

const calendarT = featureTranslator(arMessages, enMessages)
export type CalendarKey = keyof typeof arMessages

const PAGE_SIZE = 20
const RETRY_KEY: CalendarKey = "retry"

export type DayMembership = { readonly clinicId: string; readonly role: Role }

export type DoctorDayProps = {
  readonly locale: Locale
  readonly membership: DayMembership
  // UTC instant used as "now"; the default date is its Cairo calendar day.
  readonly now: string
}

export type DayQuery = {
  readonly date: string
  readonly branchId: string | null
  readonly providerId: string
  readonly page: number
}

// The user's choices. Null means the default: Cairo today, the active
// provider, all branches. Any provider, date or branch change resets page.
export type DayChoice = {
  readonly date: string | null
  readonly providerId: string | null
  readonly branchId: string | null
  readonly page: number
}

export const INITIAL_DAY_CHOICE: DayChoice = {
  date: null,
  providerId: null,
  branchId: null,
  page: 1,
}

type ProviderOption = AppointmentBookingOptions["data"]["providers"][number]
type OptionsData = AppointmentBookingOptions["data"]

export function doctorDayMenuLabel(locale: Locale): string {
  return calendarT(locale, "calendar")
}

export function canViewDoctorDay(role: Role): boolean {
  return hasPermission(role, "appointments:read")
}

export function canShowPatientLink(role: Role): boolean {
  return hasPermission(role, "patients:read")
}

export function isPlanningDate(value: string): boolean {
  return appointmentCalendarQuerySchema.shape.date.safeParse(value).success
}

function compareProviders(a: ProviderOption, b: ProviderOption): number {
  if (a.name !== b.name) return a.name < b.name ? -1 : 1
  if (a.id === b.id) return 0
  return a.id < b.id ? -1 : 1
}

// The isSelf provider opens first; with none, the first sorted provider.
export function defaultProviderId(options: OptionsData): string | null {
  const self = options.providers.find((provider) => provider.isSelf)
  if (self !== undefined) return self.id
  const [first] = [...options.providers].sort(compareProviders)
  return first?.id ?? null
}

// A chosen provider counts only if it is an active option.
export function activeProviderId(
  options: OptionsData,
  chosen: string | null,
): string | null {
  if (chosen !== null && options.providers.some((p) => p.id === chosen)) {
    return chosen
  }
  return defaultProviderId(options)
}

export function withDayChoice(
  current: DayChoice,
  change: Partial<Omit<DayChoice, "page">> | { readonly page: number },
): DayChoice {
  if ("page" in change && Object.keys(change).length === 1) {
    return { ...current, page: change.page }
  }
  return { ...current, ...change, page: 1 }
}

// Null means no list request: no active provider or an invalid date.
export function dayQueryFor(
  options: OptionsData | undefined,
  choice: DayChoice,
  now: string,
): DayQuery | null {
  if (options === undefined) return null
  const providerId = activeProviderId(options, choice.providerId)
  const date = choice.date ?? cairoDate(now)
  if (providerId === null || !isPlanningDate(date)) return null
  const branchId =
    choice.branchId !== null &&
    options.branches.some((branch) => branch.id === choice.branchId)
      ? choice.branchId
      : null
  return { date, branchId, providerId, page: choice.page }
}

export function dayKey(clinicId: string, query: DayQuery) {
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

// Doctors get one action for their own provider's appointments only.
export function doctorAction(
  appointment: Appointment,
  selfProviderId: string | null,
  role: Role,
): { readonly status: AppointmentStatus; readonly key: CalendarKey } | null {
  if (role !== "doctor" || selfProviderId === null) return null
  if (appointment.providerId !== selfProviderId) return null
  const next =
    appointment.status === "arrived"
      ? { status: "in_room" as const, key: "enterRoom" as const }
      : appointment.status === "in_room"
        ? { status: "done" as const, key: "finish" as const }
        : null
  if (next === null) return null
  return transitionDecision(appointment.status, next.status) === "change"
    ? next
    : null
}

function envelopeOf<T>(schema: ResponseSchema<T>): ResponseSchema<T> {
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

const clinicPath = (clinicId: string) =>
  `/v1/clinics/${encodeURIComponent(clinicId)}`

export function getAppointmentOptions(
  clinicId: string,
  signal?: AbortSignal,
): Promise<AppointmentBookingOptions> {
  return apiRequest(
    `${clinicPath(clinicId)}/appointment-options`,
    appointmentBookingOptionsSchema,
    { signal },
  )
}

export function getDayAppointments(
  clinicId: string,
  query: DayQuery,
  signal?: AbortSignal,
): Promise<AppointmentList> {
  const params = new URLSearchParams({
    date: query.date,
    providerId: query.providerId,
    page: String(query.page),
    pageSize: String(PAGE_SIZE),
  })
  if (query.branchId !== null) params.set("branchId", query.branchId)
  return apiRequest(
    `${clinicPath(clinicId)}/appointments?${params.toString()}`,
    appointmentListSchema,
    { signal },
  )
}

export function getAppointment(
  clinicId: string,
  appointmentId: string,
  signal?: AbortSignal,
): Promise<Appointment> {
  return apiRequest(
    `${clinicPath(clinicId)}/appointments/${encodeURIComponent(appointmentId)}`,
    envelopeOf(appointmentSchema),
    { signal },
  )
}

export function patchAppointment(
  clinicId: string,
  appointmentId: string,
  patch: AppointmentPatch,
): Promise<Appointment> {
  return apiRequest(
    `${clinicPath(clinicId)}/appointments/${encodeURIComponent(appointmentId)}`,
    envelopeOf(appointmentSchema),
    { method: "PATCH", body: patch },
  )
}

export function dayErrorKey(error: unknown): TranslationKey {
  return error instanceof ApiError ? error.messageKey : "errors.internal"
}

function byStartsAt(
  a: { readonly startsAt: string },
  b: { readonly startsAt: string },
): number {
  if (a.startsAt === b.startsAt) return 0
  return a.startsAt < b.startsAt ? -1 : 1
}

export function DoctorDay({ locale, membership, now }: DoctorDayProps) {
  const queryClient: QueryClient = useQueryClient()
  const { clinicId, role } = membership
  const access = canViewDoctorDay(role)
  const [choice, setChoice] = useState(INITIAL_DAY_CHOICE)
  const [trackedClinic, setTrackedClinic] = useState(clinicId)
  if (trackedClinic !== clinicId) {
    setTrackedClinic(clinicId)
    setChoice(INITIAL_DAY_CHOICE)
  }

  const optionsQuery = useQuery({
    queryKey: ["appointments", clinicId, "options"],
    queryFn: ({ signal }) => getAppointmentOptions(clinicId, signal),
    enabled: access,
  })
  const options = optionsQuery.data?.data
  const query = access ? dayQueryFor(options, choice, now) : null

  const dayQuery = useQuery({
    queryKey:
      query === null
        ? ["appointments", clinicId, "day", "idle"]
        : dayKey(clinicId, query),
    queryFn: ({ signal }) => {
      if (query === null) throw new Error("No day query")
      return getDayAppointments(clinicId, query, signal)
    },
    enabled: query !== null,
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

  const t = (key: CalendarKey) => calendarT(locale, key)
  const base = (key: TranslationKey) => translate(locale, key)
  const selfProviderId = options?.providers.find((p) => p.isSelf)?.id ?? null
  const date = query?.date ?? choice.date ?? cairoDate(now)
  const providerId =
    options === undefined ? null : activeProviderId(options, choice.providerId)
  const rows = dayQuery.data?.data.toSorted(byStartsAt) ?? []
  const total = dayQuery.data?.total ?? 0
  const page = query?.page ?? 1

  return (
    <div
      className="mx-auto max-w-3xl space-y-6 p-6 text-start"
      lang={locale}
      dir={direction(locale)}
    >
      <h1 className="text-2xl font-semibold text-slate-900">{t("calendar")}</h1>

      {options === undefined ? null : (
        <div className="grid gap-4 sm:grid-cols-3">
          <Select
            label={t("provider")}
            options={options.providers.map((p) => ({
              value: p.id,
              label: p.name,
            }))}
            value={providerId ?? ""}
            onChange={(event) =>
              setChoice((prev) =>
                withDayChoice(prev, { providerId: event.target.value }),
              )
            }
          />
          <Select
            label={t("branch")}
            chooseLabel={t("allBranches")}
            options={options.branches.map((b) => ({
              value: b.id,
              label: b.name,
            }))}
            value={choice.branchId ?? ""}
            onChange={(event) =>
              setChoice((prev) =>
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
            label={t("date")}
            value={choice.date ?? cairoDate(now)}
            onChange={(event) =>
              setChoice((prev) =>
                withDayChoice(prev, { date: event.target.value }),
              )
            }
          />
        </div>
      )}

      {!access ? (
        <p role="status">{base("ui.noRows")}</p>
      ) : optionsQuery.isPending ? (
        <p role="status">{base("services.loading")}</p>
      ) : optionsQuery.isError ? (
        <div role="alert" className="space-y-2">
          <p>{base(dayErrorKey(optionsQuery.error))}</p>
          <Button
            variant="secondary"
            onClick={() => void optionsQuery.refetch()}
          >
            {t(RETRY_KEY)}
          </Button>
        </div>
      ) : query === null && !isPlanningDate(date) ? (
        <p role="alert">{t("invalidDate")}</p>
      ) : query === null ? (
        <p role="status">{base("ui.noRows")}</p>
      ) : dayQuery.isPending ? (
        <p role="status">{base("services.loading")}</p>
      ) : dayQuery.isError ? (
        <div role="alert" className="space-y-2">
          <p>{base(dayErrorKey(dayQuery.error))}</p>
          <Button variant="secondary" onClick={() => void dayQuery.refetch()}>
            {t(RETRY_KEY)}
          </Button>
        </div>
      ) : rows.length === 0 ? (
        <p role="status">{base("ui.noRows")}</p>
      ) : (
        <table className="old-rows w-full border-collapse text-sm">
          <thead>
            <tr className="border-b border-slate-200">
              <th scope="col" className="py-2 text-start font-medium">
                {t("time")}
              </th>
              <th scope="col" className="py-2 text-start font-medium">
                {t("patient")}
              </th>
              <th scope="col" className="py-2 text-start font-medium">
                {t("status")}
              </th>
              <th scope="col" className="py-2 text-start font-medium" />
            </tr>
          </thead>
          <tbody>
            {rows.map((appointment) => {
              const action = doctorAction(appointment, selfProviderId, role)
              const pending =
                act.isPending && act.variables?.id === appointment.id
              return (
                <tr key={appointment.id} className="border-b border-slate-100">
                  <td className="py-2" dir="auto">
                    {formatCairoTime(appointment.startsAt, locale)}–
                    {formatCairoTime(appointment.endsAt, locale)}
                  </td>
                  <td className="py-2">
                    {canShowPatientLink(role) ? (
                      <a
                        className="underline"
                        href={`/app/patients/${appointment.patientId}`}
                      >
                        {appointment.patientName}
                      </a>
                    ) : (
                      appointment.patientName
                    )}
                  </td>
                  <td className="py-2">{t(appointment.status)}</td>
                  <td className="py-2">
                    {action === null ? null : (
                      <Button
                        variant="secondary"
                        disabled={pending}
                        onClick={() =>
                          act.mutate({
                            id: appointment.id,
                            status: action.status,
                          })
                        }
                      >
                        {t(action.key)}
                      </Button>
                    )}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      )}

      {act.isError ? (
        <p role="alert" className="text-sm text-red-700">
          {base(dayErrorKey(act.error))}
        </p>
      ) : null}

      {query === null || dayQuery.data === undefined ? null : (
        <nav className="flex items-center justify-between gap-2">
          <Button
            variant="secondary"
            disabled={page <= 1}
            onClick={() =>
              setChoice((prev) => withDayChoice(prev, { page: page - 1 }))
            }
          >
            {base("services.previous")}
          </Button>
          <Button
            variant="secondary"
            disabled={page * PAGE_SIZE >= total}
            onClick={() =>
              setChoice((prev) => withDayChoice(prev, { page: page + 1 }))
            }
          >
            {base("services.next")}
          </Button>
        </nav>
      )}
    </div>
  )
}
