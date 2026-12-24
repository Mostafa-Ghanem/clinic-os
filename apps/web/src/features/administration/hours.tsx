import type { Locale, TranslationKey } from "@clinic-os/i18n"
import { direction, featureTranslator, translate } from "@clinic-os/i18n"
import {
  type ClinicProfile,
  clinicProfileSchema,
  type Schedule,
  type ScheduleDto,
  type ScheduleException,
  type ScheduleExceptionDto,
  scheduleDtoSchema,
  scheduleExceptionDtoSchema,
  scheduleExceptionSchema,
  scheduleSchema,
} from "@clinic-os/shared/administration"
import { hasPermission, type Role } from "@clinic-os/shared/permissions"
import { Button, Input, Select } from "@clinic-os/ui/controls"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { type FormEvent, useState } from "react"
import {
  ApiError,
  apiRequest,
  formatCalendarDate,
  type ResponseSchema,
} from "../../lib/client.ts"
import arMessages from "./hours/ar.json" with { type: "json" }
import enMessages from "./hours/en.json" with { type: "json" }
import { InlineConfirm } from "./inline-confirm.tsx"

const hoursT = featureTranslator(arMessages, enMessages)
export type HoursKey = keyof typeof arMessages

const PAGE_SIZE = 20

export const EGYPT_WEEKDAYS = [6, 7, 1, 2, 3, 4, 5] as const
export type EgyptWeekday = (typeof EGYPT_WEEKDAYS)[number]

const WEEKDAY_KEYS: Readonly<Record<EgyptWeekday, HoursKey>> = {
  6: "day_6",
  7: "day_7",
  1: "day_1",
  2: "day_2",
  3: "day_3",
  4: "day_4",
  5: "day_5",
}

export type HoursMembership = {
  readonly clinicId: string
  readonly role: Role
}

export type WorkingHoursProps = {
  readonly locale?: Locale | undefined
  readonly membership: HoursMembership
}

export type ScheduleListResponse = {
  readonly data: readonly ScheduleDto[]
  readonly page: number
  readonly pageSize: number
  readonly total: number
}

export type ExceptionListResponse = {
  readonly data: readonly ScheduleExceptionDto[]
  readonly page: number
  readonly pageSize: number
  readonly total: number
}

export type ExceptionCreateResult = {
  readonly exception: ScheduleExceptionDto
  readonly bookedCount: number
}

export type ScheduleFormValues = {
  readonly weekday: EgyptWeekday
  readonly startTime: string
  readonly endTime: string
  readonly slotMin: string
}

export type ExceptionFormValues = {
  readonly date: string
  readonly kind: "off" | "extra"
  readonly startTime: string
  readonly endTime: string
  readonly reason: string
}

export const INITIAL_SCHEDULE_FORM: ScheduleFormValues = {
  weekday: 6,
  startTime: "09:00",
  endTime: "17:00",
  slotMin: "15",
}

export const INITIAL_EXCEPTION_FORM: ExceptionFormValues = {
  date: "",
  kind: "off",
  startTime: "18:00",
  endTime: "24:00",
  reason: "",
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function unwrapData(input: unknown): unknown {
  if (!isPlainRecord(input) || !Object.hasOwn(input, "data")) {
    throw new TypeError("Invalid response envelope")
  }
  return input.data
}

const profileResponseSchema: ResponseSchema<ClinicProfile> = {
  parse: (input: unknown) => clinicProfileSchema.parse(unwrapData(input)),
}

const scheduleItemSchema: ResponseSchema<ScheduleDto> = {
  parse: (input: unknown) => scheduleDtoSchema.parse(unwrapData(input)),
}

const scheduleListResponseSchema: ResponseSchema<ScheduleListResponse> = {
  parse(input: unknown): ScheduleListResponse {
    if (
      !isPlainRecord(input) ||
      !Array.isArray(input.data) ||
      typeof input.page !== "number" ||
      typeof input.pageSize !== "number" ||
      typeof input.total !== "number"
    ) {
      throw new TypeError("Invalid schedule list response")
    }
    return {
      data: input.data.map((item) => scheduleDtoSchema.parse(item)),
      page: input.page,
      pageSize: input.pageSize,
      total: input.total,
    }
  },
}

const exceptionItemSchema: ResponseSchema<ScheduleExceptionDto> = {
  parse: (input: unknown) =>
    scheduleExceptionDtoSchema.parse(unwrapData(input)),
}

const exceptionCreateSchema: ResponseSchema<ExceptionCreateResult> = {
  parse(input: unknown): ExceptionCreateResult {
    if (!isPlainRecord(input) || !Object.hasOwn(input, "data")) {
      throw new TypeError("Invalid exception response")
    }
    const rawData = input.data
    let bookedCount = 0
    if (typeof input.bookedCount === "number") {
      bookedCount = input.bookedCount
    } else if (
      isPlainRecord(rawData) &&
      typeof rawData.bookedCount === "number"
    ) {
      bookedCount = rawData.bookedCount
    }
    if (isPlainRecord(rawData) && "bookedCount" in rawData) {
      const { bookedCount: _ignored, ...rest } = rawData
      return {
        exception: scheduleExceptionDtoSchema.parse(rest),
        bookedCount,
      }
    }
    return {
      exception: scheduleExceptionDtoSchema.parse(rawData),
      bookedCount,
    }
  },
}

const exceptionListResponseSchema: ResponseSchema<ExceptionListResponse> = {
  parse(input: unknown): ExceptionListResponse {
    if (
      !isPlainRecord(input) ||
      !Array.isArray(input.data) ||
      typeof input.page !== "number" ||
      typeof input.pageSize !== "number" ||
      typeof input.total !== "number"
    ) {
      throw new TypeError("Invalid exception list response")
    }
    return {
      data: input.data.map((item) => scheduleExceptionDtoSchema.parse(item)),
      page: input.page,
      pageSize: input.pageSize,
      total: input.total,
    }
  },
}

export function canWriteSchedule(role: Role): boolean {
  return hasPermission(role, "schedule:write")
}

export function weekdayLabel(locale: Locale, weekday: EgyptWeekday): string {
  return hoursT(locale, WEEKDAY_KEYS[weekday])
}

export function weekdayDisplay(locale: Locale, weekday: number): string {
  const match = EGYPT_WEEKDAYS.find((day) => day === weekday)
  return match !== undefined ? weekdayLabel(locale, match) : String(weekday)
}

export function buildSchedulePayload(
  providerId: string,
  branchId: string,
  values: ScheduleFormValues,
): Schedule | null {
  const slotMin = Number(values.slotMin)
  if (!Number.isInteger(slotMin)) {
    return null
  }
  const parsed = scheduleSchema.safeParse({
    providerId,
    branchId,
    weekday: values.weekday,
    startTime: values.startTime.trim(),
    endTime: values.endTime.trim(),
    slotMin,
  })
  return parsed.success ? parsed.data : null
}

export function buildExceptionPayload(
  providerId: string,
  branchId: string,
  values: ExceptionFormValues,
): ScheduleException | null {
  const reason = values.reason.trim()
  const base = {
    providerId,
    branchId,
    date: values.date.trim(),
    ...(reason === "" ? {} : { reason }),
  }
  if (values.kind === "off") {
    const parsed = scheduleExceptionSchema.safeParse({ ...base, kind: "off" })
    return parsed.success ? parsed.data : null
  }
  const startTime = values.startTime.trim()
  const endTime = values.endTime.trim()
  if (startTime === "" || endTime === "") {
    return null
  }
  const parsed = scheduleExceptionSchema.safeParse({
    ...base,
    kind: "extra",
    startTime,
    endTime,
  })
  return parsed.success ? parsed.data : null
}

export type BookedWarning = {
  readonly date: string
  readonly count: number
}

export function bookedWarningFor(
  payload: { readonly kind: "off" | "extra"; readonly date: string },
  bookedCount: number,
): BookedWarning | null {
  return payload.kind === "off" && bookedCount > 0
    ? { date: payload.date, count: bookedCount }
    : null
}

export function appointmentsPathFor(clinicId: string, date: string): string {
  const query = new URLSearchParams({ date })
  return `/reception/clinics/${encodeURIComponent(clinicId)}/appointments?${query.toString()}`
}

export function canStartSave(busy: boolean, hasSelection: boolean): boolean {
  return !busy && hasSelection
}

export function getClinicProfile(
  clinicId: string,
  signal?: AbortSignal,
): Promise<ClinicProfile> {
  return apiRequest(`/v1/clinics/${clinicId}/profile`, profileResponseSchema, {
    signal,
  })
}

export function getSchedules(
  clinicId: string,
  providerId: string,
  branchId: string,
  signal?: AbortSignal,
): Promise<ScheduleListResponse> {
  const params = new URLSearchParams({
    providerId,
    branchId,
    page: "1",
    pageSize: String(PAGE_SIZE),
  })
  return apiRequest(
    `/v1/clinics/${clinicId}/schedules?${params.toString()}`,
    scheduleListResponseSchema,
    { signal },
  )
}

export function createSchedule(
  clinicId: string,
  input: Schedule,
): Promise<ScheduleDto> {
  return apiRequest(`/v1/clinics/${clinicId}/schedules`, scheduleItemSchema, {
    method: "POST",
    body: input,
  })
}

export function updateSchedule(
  clinicId: string,
  id: string,
  input: Schedule,
): Promise<ScheduleDto> {
  return apiRequest(
    `/v1/clinics/${clinicId}/schedules/${id}`,
    scheduleItemSchema,
    { method: "PATCH", body: input },
  )
}

export function deleteSchedule(
  clinicId: string,
  id: string,
): Promise<undefined> {
  return apiRequest(`/v1/clinics/${clinicId}/schedules/${id}`, null, {
    method: "DELETE",
  })
}

export function getScheduleExceptions(
  clinicId: string,
  providerId: string,
  branchId: string,
  signal?: AbortSignal,
): Promise<ExceptionListResponse> {
  const params = new URLSearchParams({
    providerId,
    branchId,
    page: "1",
    pageSize: String(PAGE_SIZE),
  })
  return apiRequest(
    `/v1/clinics/${clinicId}/schedule-exceptions?${params.toString()}`,
    exceptionListResponseSchema,
    { signal },
  )
}

export function createScheduleException(
  clinicId: string,
  input: ScheduleException,
): Promise<ExceptionCreateResult> {
  return apiRequest(
    `/v1/clinics/${clinicId}/schedule-exceptions`,
    exceptionCreateSchema,
    { method: "POST", body: input },
  )
}

export function updateScheduleException(
  clinicId: string,
  id: string,
  input: ScheduleException,
): Promise<ScheduleExceptionDto> {
  return apiRequest(
    `/v1/clinics/${clinicId}/schedule-exceptions/${id}`,
    exceptionItemSchema,
    { method: "PATCH", body: input },
  )
}

export function deleteScheduleException(
  clinicId: string,
  id: string,
): Promise<undefined> {
  return apiRequest(`/v1/clinics/${clinicId}/schedule-exceptions/${id}`, null, {
    method: "DELETE",
  })
}

function errorKeyFor(error: unknown): TranslationKey {
  return error instanceof ApiError ? error.messageKey : "errors.internal"
}

export type WeekdayOption = { readonly value: string; readonly label: string }

export function SaveErrorNotice({
  message,
}: {
  readonly message: string | null
}) {
  if (message === null) {
    return null
  }
  return (
    <p role="alert" className="text-sm text-danger">
      {message}
    </p>
  )
}

export function BookedWarningNotice({
  locale,
  clinicId,
  warning,
}: {
  readonly locale: Locale
  readonly clinicId: string
  readonly warning: BookedWarning | null
}) {
  if (warning === null) {
    return null
  }
  const countText = `${hoursT(locale, "stillBooked")}: ${warning.count}`
  return (
    <div
      role="status"
      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warn bg-warn-soft p-3 text-sm text-warn"
    >
      <span>{countText}</span>
      <a
        href={appointmentsPathFor(clinicId, warning.date)}
        className="font-medium underline"
      >
        {hoursT(locale, "openAppointments")}
      </a>
    </div>
  )
}

export function RemovalConfirm({
  locale,
  busy,
  onConfirm,
  onCancel,
}: {
  readonly locale: Locale
  readonly busy: boolean
  readonly onConfirm: () => void
  readonly onCancel: () => void
}) {
  return (
    <InlineConfirm
      message={hoursT(locale, "confirmRemove")}
      confirmLabel={hoursT(locale, "confirm")}
      cancelLabel={hoursT(locale, "cancel")}
      busy={busy}
      onConfirm={onConfirm}
      onCancel={onCancel}
    />
  )
}

export function SaveActions({
  locale,
  busy,
  editing,
  onCancel,
}: {
  readonly locale: Locale
  readonly busy: boolean
  readonly editing: boolean
  readonly onCancel: () => void
}) {
  return (
    <div className="flex gap-2">
      <Button type="submit" disabled={busy}>
        {editing ? hoursT(locale, "save") : hoursT(locale, "add")}
      </Button>
      {editing ? (
        <Button variant="secondary" onClick={onCancel}>
          {hoursT(locale, "cancel")}
        </Button>
      ) : null}
    </div>
  )
}

export function ScheduleFields({
  locale,
  values,
  weekdayOptions,
  onChange,
}: {
  readonly locale: Locale
  readonly values: ScheduleFormValues
  readonly weekdayOptions: readonly WeekdayOption[]
  readonly onChange: (patch: Partial<ScheduleFormValues>) => void
}) {
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-4">
        <Select
          label={hoursT(locale, "weekday")}
          value={String(values.weekday)}
          options={weekdayOptions}
          onChange={(event) => {
            const next = EGYPT_WEEKDAYS.find(
              (day) => String(day) === event.currentTarget.value,
            )
            if (next !== undefined) {
              onChange({ weekday: next })
            }
          }}
        />
        <Input
          label={hoursT(locale, "start")}
          value={values.startTime}
          dir="ltr"
          placeholder="09:00"
          onChange={(event) =>
            onChange({ startTime: event.currentTarget.value })
          }
        />
        <Input
          label={hoursT(locale, "end")}
          value={values.endTime}
          dir="ltr"
          placeholder="24:00"
          list="clinic-hours-end-options"
          onChange={(event) => onChange({ endTime: event.currentTarget.value })}
        />
        <Input
          type="number"
          min={5}
          max={240}
          step={5}
          label={hoursT(locale, "slot")}
          value={values.slotMin}
          onChange={(event) => onChange({ slotMin: event.currentTarget.value })}
        />
      </div>
      <datalist id="clinic-hours-end-options">
        <option value="24:00" />
      </datalist>
      <p className="text-start text-xs text-muted">
        {hoursT(locale, "midnight")}
      </p>
    </>
  )
}

export function WorkingHours({ locale = "ar", membership }: WorkingHoursProps) {
  const queryClient = useQueryClient()
  const [scopeClinicId, setScopeClinicId] = useState(membership.clinicId)
  const [chosenProviderId, setChosenProviderId] = useState("")
  const [chosenBranchId, setChosenBranchId] = useState("")
  const [editingScheduleId, setEditingScheduleId] = useState<string | null>(
    null,
  )
  const [scheduleForm, setScheduleForm] = useState<ScheduleFormValues>(
    INITIAL_SCHEDULE_FORM,
  )
  const [editingExceptionId, setEditingExceptionId] = useState<string | null>(
    null,
  )
  const [exceptionForm, setExceptionForm] = useState<ExceptionFormValues>(
    INITIAL_EXCEPTION_FORM,
  )
  const [confirmRemove, setConfirmRemove] = useState<{
    readonly kind: "schedule" | "exception"
    readonly id: string
  } | null>(null)
  const [bookedWarning, setBookedWarning] = useState<BookedWarning | null>(null)
  const [saveError, setSaveError] = useState<string | null>(null)

  if (scopeClinicId !== membership.clinicId) {
    setScopeClinicId(membership.clinicId)
    setChosenProviderId("")
    setChosenBranchId("")
    setEditingScheduleId(null)
    setScheduleForm(INITIAL_SCHEDULE_FORM)
    setEditingExceptionId(null)
    setExceptionForm(INITIAL_EXCEPTION_FORM)
    setConfirmRemove(null)
    setBookedWarning(null)
    setSaveError(null)
  }

  const allowed = canWriteSchedule(membership.role)
  const dir = direction(locale)
  const title = hoursT(locale, "title")

  const profileQuery = useQuery({
    queryKey: ["administration", membership.clinicId, "profile"],
    queryFn: ({ signal }) => getClinicProfile(membership.clinicId, signal),
    enabled: allowed,
    retry: false,
  })

  const providers = profileQuery.data?.providers ?? []
  const branches = profileQuery.data?.branches ?? []
  const activeProviderId = providers.some((p) => p.id === chosenProviderId)
    ? chosenProviderId
    : (providers[0]?.id ?? "")
  const activeBranchId = branches.some((b) => b.id === chosenBranchId)
    ? chosenBranchId
    : (branches[0]?.id ?? "")
  const hasSelection = activeProviderId !== "" && activeBranchId !== ""

  const schedulesQuery = useQuery({
    queryKey: [
      "administration",
      membership.clinicId,
      "schedules",
      activeProviderId,
      activeBranchId,
    ],
    queryFn: ({ signal }) =>
      getSchedules(
        membership.clinicId,
        activeProviderId,
        activeBranchId,
        signal,
      ),
    enabled: allowed && hasSelection,
    retry: false,
  })

  const exceptionsQuery = useQuery({
    queryKey: [
      "administration",
      membership.clinicId,
      "schedule-exceptions",
      activeProviderId,
      activeBranchId,
    ],
    queryFn: ({ signal }) =>
      getScheduleExceptions(
        membership.clinicId,
        activeProviderId,
        activeBranchId,
        signal,
      ),
    enabled: allowed && hasSelection,
    retry: false,
  })

  const refreshSchedules = () => {
    void queryClient.invalidateQueries({
      queryKey: ["administration", membership.clinicId, "schedules"],
    })
  }

  const refreshExceptions = () => {
    void queryClient.invalidateQueries({
      queryKey: ["administration", membership.clinicId, "schedule-exceptions"],
    })
  }

  const saveScheduleMutation = useMutation({
    mutationFn: (payload: Schedule) =>
      editingScheduleId !== null
        ? updateSchedule(membership.clinicId, editingScheduleId, payload)
        : createSchedule(membership.clinicId, payload),
    onSuccess: () => {
      setSaveError(null)
      setEditingScheduleId(null)
      setScheduleForm(INITIAL_SCHEDULE_FORM)
      refreshSchedules()
    },
    onError: (error) => {
      setSaveError(translate(locale, errorKeyFor(error)))
    },
  })

  const removeScheduleMutation = useMutation({
    mutationFn: (id: string) => deleteSchedule(membership.clinicId, id),
    onSuccess: () => {
      setSaveError(null)
      setConfirmRemove(null)
      refreshSchedules()
    },
    onError: (error) => {
      setSaveError(translate(locale, errorKeyFor(error)))
    },
  })

  const saveExceptionMutation = useMutation({
    mutationFn: async (
      payload: ScheduleException,
    ): Promise<ExceptionCreateResult> => {
      if (editingExceptionId !== null) {
        const updated = await updateScheduleException(
          membership.clinicId,
          editingExceptionId,
          payload,
        )
        return { exception: updated, bookedCount: 0 }
      }
      return createScheduleException(membership.clinicId, payload)
    },
    onSuccess: (result, payload) => {
      setSaveError(null)
      setEditingExceptionId(null)
      setExceptionForm(INITIAL_EXCEPTION_FORM)
      setBookedWarning(bookedWarningFor(payload, result.bookedCount))
      refreshExceptions()
    },
    onError: (error) => {
      setSaveError(translate(locale, errorKeyFor(error)))
    },
  })

  const removeExceptionMutation = useMutation({
    mutationFn: (id: string) =>
      deleteScheduleException(membership.clinicId, id),
    onSuccess: () => {
      setSaveError(null)
      setConfirmRemove(null)
      refreshExceptions()
    },
    onError: (error) => {
      setSaveError(translate(locale, errorKeyFor(error)))
    },
  })

  if (!allowed) {
    return (
      <section dir={dir} className="mx-auto max-w-4xl space-y-4">
        <h1 className="text-start text-2xl font-semibold">{title}</h1>
        <p role="alert" className="text-sm text-danger">
          {translate(locale, "errors.forbidden")}
        </p>
      </section>
    )
  }

  const busy =
    saveScheduleMutation.isPending ||
    removeScheduleMutation.isPending ||
    saveExceptionMutation.isPending ||
    removeExceptionMutation.isPending

  function handleScheduleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!canStartSave(busy, hasSelection)) {
      return
    }
    const payload = buildSchedulePayload(
      activeProviderId,
      activeBranchId,
      scheduleForm,
    )
    if (payload === null) {
      setSaveError(translate(locale, "errors.validation"))
      return
    }
    saveScheduleMutation.mutate(payload)
  }

  function handleExceptionSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!canStartSave(busy, hasSelection)) {
      return
    }
    const payload = buildExceptionPayload(
      activeProviderId,
      activeBranchId,
      exceptionForm,
    )
    if (payload === null) {
      setSaveError(translate(locale, "errors.validation"))
      return
    }
    saveExceptionMutation.mutate(payload)
  }

  const weekdayOptions = EGYPT_WEEKDAYS.map((day) => ({
    value: String(day),
    label: weekdayLabel(locale, day),
  }))

  return (
    <section dir={dir} className="mx-auto max-w-4xl space-y-6">
      <h1 className="text-start text-2xl font-semibold">{title}</h1>

      <SaveErrorNotice message={saveError} />
      <BookedWarningNotice
        locale={locale}
        clinicId={membership.clinicId}
        warning={bookedWarning}
      />

      {profileQuery.isPending ? (
        <p role="status" className="text-sm text-muted">
          {translate(locale, "services.loading")}
        </p>
      ) : profileQuery.error !== null ? (
        <div role="alert" className="space-y-2">
          <p className="text-sm text-danger">
            {translate(locale, errorKeyFor(profileQuery.error))}
          </p>
          <Button
            variant="secondary"
            onClick={() => void profileQuery.refetch()}
          >
            {hoursT(locale, "retry")}
          </Button>
        </div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          <Select
            label={hoursT(locale, "doctor")}
            value={activeProviderId}
            options={providers.map((p) => ({
              value: p.id,
              label: p.displayName,
            }))}
            onChange={(event) => {
              setChosenProviderId(event.currentTarget.value)
              setEditingScheduleId(null)
              setEditingExceptionId(null)
              setConfirmRemove(null)
            }}
          />
          <Select
            label={hoursT(locale, "branch")}
            value={activeBranchId}
            options={branches.map((b) => ({
              value: b.id,
              label: b.name,
            }))}
            onChange={(event) => {
              setChosenBranchId(event.currentTarget.value)
              setEditingScheduleId(null)
              setEditingExceptionId(null)
              setConfirmRemove(null)
            }}
          />
        </div>
      )}

      {hasSelection ? (
        <>
          <form
            onSubmit={handleScheduleSubmit}
            className="space-y-3 rounded-xl border border-line bg-surface p-4"
          >
            <h2
              id="weekly-hours"
              tabIndex={-1}
              className="text-start text-xl font-semibold"
            >
              {title}
            </h2>
            <ScheduleFields
              locale={locale}
              values={scheduleForm}
              weekdayOptions={weekdayOptions}
              onChange={(patch) =>
                setScheduleForm((prev) => ({ ...prev, ...patch }))
              }
            />
            <SaveActions
              locale={locale}
              busy={busy}
              editing={editingScheduleId !== null}
              onCancel={() => {
                setEditingScheduleId(null)
                setScheduleForm(INITIAL_SCHEDULE_FORM)
              }}
            />
          </form>

          {schedulesQuery.isPending ? (
            <p role="status" className="text-sm text-muted">
              {translate(locale, "services.loading")}
            </p>
          ) : schedulesQuery.data !== undefined &&
            schedulesQuery.data.data.length === 0 ? (
            <p className="text-sm text-muted">
              {hoursT(locale, "noSchedules")}
            </p>
          ) : schedulesQuery.data !== undefined ? (
            <div className="space-y-2">
              {schedulesQuery.data.data.map((row) => (
                <div
                  key={row.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-surface p-3"
                >
                  <div className="text-sm text-ink">
                    <span className="font-medium">
                      {weekdayDisplay(locale, row.weekday)}
                    </span>{" "}
                    ·{" "}
                    <span dir="ltr">
                      {row.startTime}–{row.endTime}
                    </span>{" "}
                    · {row.slotMin}
                  </div>
                  <div className="flex gap-2">
                    <Button
                      variant="secondary"
                      disabled={busy}
                      onClick={() => {
                        const day =
                          EGYPT_WEEKDAYS.find((d) => d === row.weekday) ?? 6
                        setEditingScheduleId(row.id)
                        setScheduleForm({
                          weekday: day,
                          startTime: row.startTime,
                          endTime: row.endTime,
                          slotMin: String(row.slotMin),
                        })
                      }}
                    >
                      {hoursT(locale, "edit")}
                    </Button>
                    <Button
                      variant="danger"
                      disabled={busy}
                      onClick={() =>
                        setConfirmRemove({ kind: "schedule", id: row.id })
                      }
                    >
                      {hoursT(locale, "remove")}
                    </Button>
                  </div>
                  {confirmRemove?.kind === "schedule" &&
                  confirmRemove.id === row.id ? (
                    <RemovalConfirm
                      locale={locale}
                      busy={busy}
                      onConfirm={() => {
                        document.getElementById("weekly-hours")?.focus()
                        removeScheduleMutation.mutate(row.id)
                      }}
                      onCancel={() => setConfirmRemove(null)}
                    />
                  ) : null}
                </div>
              ))}
            </div>
          ) : null}

          <form
            onSubmit={handleExceptionSubmit}
            className="space-y-3 rounded-xl border border-line bg-surface p-4"
          >
            <h2
              id="day-exceptions"
              tabIndex={-1}
              className="text-start text-xl font-semibold"
            >
              {hoursT(locale, "exceptions")}
            </h2>
            <div className="grid gap-3 sm:grid-cols-3">
              <Input
                type="date"
                label={hoursT(locale, "date")}
                value={exceptionForm.date}
                onChange={(event) => {
                  const date = event.currentTarget.value
                  setExceptionForm((prev) => ({ ...prev, date }))
                }}
              />
              <Select
                label={hoursT(locale, "kind")}
                value={exceptionForm.kind}
                options={[
                  { value: "off", label: hoursT(locale, "off") },
                  { value: "extra", label: hoursT(locale, "extra") },
                ]}
                onChange={(event) => {
                  const kind =
                    event.currentTarget.value === "extra" ? "extra" : "off"
                  setExceptionForm((prev) => ({ ...prev, kind }))
                }}
              />
              <Input
                label={hoursT(locale, "reason")}
                value={exceptionForm.reason}
                onChange={(event) => {
                  const reason = event.currentTarget.value
                  setExceptionForm((prev) => ({ ...prev, reason }))
                }}
              />
            </div>
            {exceptionForm.kind === "extra" ? (
              <div className="grid gap-3 sm:grid-cols-2">
                <Input
                  label={hoursT(locale, "start")}
                  value={exceptionForm.startTime}
                  dir="ltr"
                  onChange={(event) => {
                    const startTime = event.currentTarget.value
                    setExceptionForm((prev) => ({ ...prev, startTime }))
                  }}
                />
                <Input
                  label={hoursT(locale, "end")}
                  value={exceptionForm.endTime}
                  dir="ltr"
                  list="clinic-hours-end-options"
                  onChange={(event) => {
                    const endTime = event.currentTarget.value
                    setExceptionForm((prev) => ({ ...prev, endTime }))
                  }}
                />
              </div>
            ) : null}
            <div className="flex gap-2">
              <Button type="submit" disabled={busy}>
                {editingExceptionId !== null
                  ? hoursT(locale, "save")
                  : hoursT(locale, "add")}
              </Button>
              {editingExceptionId !== null ? (
                <Button
                  variant="secondary"
                  onClick={() => {
                    setEditingExceptionId(null)
                    setExceptionForm(INITIAL_EXCEPTION_FORM)
                  }}
                >
                  {hoursT(locale, "cancel")}
                </Button>
              ) : null}
            </div>
          </form>

          {exceptionsQuery.isPending ? (
            <p role="status" className="text-sm text-muted">
              {translate(locale, "services.loading")}
            </p>
          ) : exceptionsQuery.data !== undefined &&
            exceptionsQuery.data.data.length === 0 ? (
            <p className="text-sm text-muted">
              {hoursT(locale, "noExceptions")}
            </p>
          ) : exceptionsQuery.data !== undefined ? (
            <div className="space-y-2">
              {exceptionsQuery.data.data.map((row) => (
                <div
                  key={row.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-surface p-3"
                >
                  <div className="text-sm text-ink">
                    <span className="font-medium">
                      {formatCalendarDate(row.date, locale)}
                    </span>{" "}
                    · {hoursT(locale, row.kind === "off" ? "off" : "extra")}
                    {row.kind === "extra" &&
                    row.startTime !== null &&
                    row.endTime !== null ? (
                      <>
                        {" "}
                        ·{" "}
                        <span dir="ltr">
                          {row.startTime}–{row.endTime}
                        </span>
                      </>
                    ) : null}
                  </div>
                  <div className="flex gap-2">
                    <Button
                      variant="secondary"
                      disabled={busy}
                      onClick={() => {
                        setEditingExceptionId(row.id)
                        setExceptionForm({
                          date: row.date,
                          kind: row.kind,
                          startTime: row.startTime ?? "18:00",
                          endTime: row.endTime ?? "24:00",
                          reason: row.reason ?? "",
                        })
                      }}
                    >
                      {hoursT(locale, "edit")}
                    </Button>
                    <Button
                      variant="danger"
                      disabled={busy}
                      onClick={() =>
                        setConfirmRemove({ kind: "exception", id: row.id })
                      }
                    >
                      {hoursT(locale, "remove")}
                    </Button>
                  </div>
                  {confirmRemove?.kind === "exception" &&
                  confirmRemove.id === row.id ? (
                    <RemovalConfirm
                      locale={locale}
                      busy={busy}
                      onConfirm={() => {
                        document.getElementById("day-exceptions")?.focus()
                        removeExceptionMutation.mutate(row.id)
                      }}
                      onCancel={() => setConfirmRemove(null)}
                    />
                  ) : null}
                </div>
              ))}
            </div>
          ) : null}
        </>
      ) : null}
    </section>
  )
}
