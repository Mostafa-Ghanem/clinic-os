import type { Locale, TranslationKey } from "@clinic-os/i18n"
import { featureTranslator, translate } from "@clinic-os/i18n"
import type {
  Appointment,
  AppointmentBookingOptions,
} from "@clinic-os/shared/appointments"
import { hasPermission, type Role } from "@clinic-os/shared/permissions"
import { Choice } from "@clinic-os/ui/choice"
import { Combobox, type ComboboxOption } from "@clinic-os/ui/combobox"
import { Button, Input, Select } from "@clinic-os/ui/controls"
import { ErrorState, Loading } from "@clinic-os/ui/states"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import {
  type Dispatch,
  type FormEvent,
  type SetStateAction,
  useEffect,
  useRef,
  useState,
} from "react"
import { ApiError, formatCairoTime } from "../../../lib/client.ts"
import { Code } from "../../../lib/text.tsx"
import { createPatient } from "../../patients/api.ts"
import { PatientForm, type PatientSave } from "../../patients/form.tsx"
import { isPlanningDate } from "../api.ts"
import calendarAr from "../calendar/ar.json" with { type: "json" }
import calendarEn from "../calendar/en.json" with { type: "json" }
import { rescheduleT } from "../reschedule.tsx"
import arMessages from "./ar.json" with { type: "json" }
import {
  type AppointmentBookingRequest,
  afterBooked,
  afterSlotConflict,
  type Booking,
  bookingRequest,
  createAppointment,
  getOfferedSlots,
  hasMoreMatches,
  receptionErrorKey,
  searchPatients,
  withBookingPatient,
  withBookingScope,
  withBookingSlot,
  withBookingSource,
} from "./booking.ts"
import enMessages from "./en.json" with { type: "json" }
import { focusFirstField } from "./focus.ts"

const receptionT = featureTranslator(arMessages, enMessages)
const calendarT = featureTranslator(calendarAr, calendarEn)

const NEW_PATIENT = "new-patient"
// Longer lists become a drop-down.
const MAX_CHOICES = 6

type Scope = "branchId" | "providerId" | "serviceId"

export type BookingFormProps = {
  readonly locale: Locale
  readonly clinicId: string
  readonly staffRole: Role
  readonly options: AppointmentBookingOptions["data"]
  readonly booking: Booking
  readonly onChange: Dispatch<SetStateAction<Booking>>
  readonly onBooked: (appointment: Appointment) => void
}

export function BookingForm({
  locale,
  clinicId,
  staffRole,
  options,
  booking,
  onChange,
  onBooked,
}: BookingFormProps) {
  const queryClient = useQueryClient()
  const t = (key: keyof typeof arMessages) => receptionT(locale, key)
  const c = (key: keyof typeof calendarAr) => calendarT(locale, key)
  const base = (key: TranslationKey) => translate(locale, key)
  const [query, setQuery] = useState("")
  const [creating, setCreating] = useState(false)
  const [saving, setSaving] = useState(false)
  const [conflict, setConflict] = useState(false)
  const inFlight = useRef(false)
  const search = query.trim()

  // A clinic with one branch has nothing to choose.
  const onlyBranch =
    options.branches.length === 1 ? (options.branches[0]?.id ?? null) : null
  useEffect(() => {
    if (onlyBranch === null) return
    onChange((current) =>
      current.branchId === null
        ? withBookingScope(current, { branchId: onlyBranch })
        : current,
    )
  }, [onlyBranch, onChange])

  const { branchId, providerId, serviceId, date } = booking
  const slotScope =
    branchId !== null &&
    providerId !== null &&
    serviceId !== null &&
    isPlanningDate(date)
      ? { date, branchId, providerId, serviceId }
      : null
  const slotsQuery = useQuery({
    queryKey: [
      "appointments",
      clinicId,
      "slots",
      date,
      branchId,
      providerId,
      serviceId,
    ],
    queryFn: ({ signal }) => {
      if (slotScope === null) throw new Error("No slot scope")
      return getOfferedSlots(clinicId, slotScope, signal)
    },
    enabled: slotScope !== null,
  })
  const offered =
    slotsQuery.data?.data.toSorted((a, b) =>
      a.startsAt < b.startsAt ? -1 : 1,
    ) ?? []

  const searchQuery = useQuery({
    queryKey: ["patients", clinicId, "search", search],
    queryFn: ({ signal }) => searchPatients(clinicId, search, signal),
    enabled: search !== "",
  })
  const matches = searchQuery.data?.data ?? []

  const book = useMutation({
    mutationFn: (body: AppointmentBookingRequest) =>
      createAppointment(clinicId, body),
    onMutate: () => setConflict(false),
    onSuccess: (appointment) => {
      onChange(afterBooked)
      void queryClient.invalidateQueries({
        queryKey: ["appointments", clinicId, "day"],
      })
      void queryClient.invalidateQueries({
        queryKey: ["appointments", clinicId, "slots"],
      })
      onBooked(appointment)
    },
    onError: (error) => {
      if (error instanceof ApiError && error.status === 409) {
        setConflict(true)
        onChange(afterSlotConflict)
        void queryClient.invalidateQueries({
          queryKey: ["appointments", clinicId, "slots"],
        })
      }
    },
    onSettled: () => {
      inFlight.current = false
    },
  })

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const body = bookingRequest(booking, offered)
    if (body === null || inFlight.current) return
    inFlight.current = true
    book.mutate(body)
  }

  // The new file is chosen for the booking as soon as it is saved.
  async function savePatient(save: PatientSave) {
    if (save.mode !== "create") return
    setSaving(true)
    try {
      const patient = await createPatient(clinicId, save.input)
      onChange((current) =>
        withBookingPatient(current, {
          id: patient.id,
          fullName: patient.fullName,
          phoneE164: patient.phoneE164,
        }),
      )
      setCreating(false)
      void queryClient.invalidateQueries({ queryKey: ["patients", clinicId] })
    } finally {
      setSaving(false)
    }
  }

  // The button that opened the form is gone, so typing starts in the form.
  if (creating) {
    return (
      <div ref={focusFirstField}>
        <PatientForm
          locale={locale}
          clinicId={clinicId}
          current={null}
          pending={saving}
          onSave={savePatient}
          onCancel={() => setCreating(false)}
        />
      </div>
    )
  }

  const canAddPatient = hasPermission(staffRole, "patients:write")
  const found: ComboboxOption[] = matches.map((patient) => ({
    id: patient.id,
    label: patient.fullName,
    detail: patient.phoneE164 ?? undefined,
  }))
  if (canAddPatient && !searchQuery.isFetching) {
    found.push({ id: NEW_PATIENT, label: t("newPatient") })
  }

  function pickPatient(id: string) {
    if (id === NEW_PATIENT) {
      setCreating(true)
      return
    }
    const patient = matches.find((match) => match.id === id)
    if (patient === undefined) return
    setQuery("")
    onChange((current) =>
      withBookingPatient(current, {
        id: patient.id,
        fullName: patient.fullName,
        phoneE164: patient.phoneE164,
      }),
    )
  }

  function scopeField(
    key: Scope,
    legend: string,
    choices: readonly { readonly value: string; readonly label: string }[],
  ) {
    const set = (value: string) =>
      onChange((current) =>
        withBookingScope(current, {
          [key]: value === "" ? null : value,
        } as Pick<Booking, Scope>),
      )
    return choices.length <= MAX_CHOICES ? (
      <Choice
        legend={legend}
        options={choices}
        value={booking[key] ?? ""}
        onChange={set}
      />
    ) : (
      <Select
        label={legend}
        chooseLabel={base("ui.choose")}
        options={choices}
        value={booking[key] ?? ""}
        onChange={(event) => set(event.target.value)}
      />
    )
  }

  return (
    <div className="space-y-4">
      {booking.patient === null ? (
        <div className="space-y-2">
          <Combobox
            label={t("patient")}
            placeholder={t("patientPlaceholder")}
            query={query}
            onQueryChange={setQuery}
            options={search === "" ? [] : found}
            onPick={pickPatient}
            emptyLabel={
              search === "" ? t("patientPlaceholder") : t("noPatients")
            }
            busyLabel={
              search !== "" && searchQuery.isFetching
                ? t("searching")
                : undefined
            }
          />
          {searchQuery.isError ? (
            <ErrorState
              title={base(receptionErrorKey(searchQuery.error))}
              retryLabel={c("retry")}
              onRetry={() => void searchQuery.refetch()}
            />
          ) : null}
          {hasMoreMatches(searchQuery.data?.total ?? 0, matches.length) ? (
            <p role="status" className="text-sm text-muted">
              {rescheduleT(locale, "moreMatches")}
            </p>
          ) : null}
          {canAddPatient ? (
            <Button variant="ghost" onClick={() => setCreating(true)}>
              {t("addPatient")}
            </Button>
          ) : (
            <a className="underline" href="/reception/patients">
              {t("addPatient")}
            </a>
          )}
        </div>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-sunken px-4 py-2">
          <p className="font-semibold">
            {booking.patient.fullName}{" "}
            <Code>{booking.patient.phoneE164 ?? ""}</Code>
          </p>
          <Button
            variant="secondary"
            onClick={() =>
              onChange((current) => withBookingPatient(current, null))
            }
          >
            {t("clearPatient")}
          </Button>
        </div>
      )}

      <form onSubmit={submit} className="space-y-4">
        <Choice
          legend={t("source")}
          options={[
            { value: "phone", label: t("bookPhone") },
            { value: "walk_in", label: t("walkIn") },
          ]}
          value={booking.source}
          onChange={(value) =>
            onChange((current) =>
              withBookingSource(
                current,
                value === "walk_in" ? "walk_in" : "phone",
              ),
            )
          }
        />
        {onlyBranch === null
          ? scopeField(
              "branchId",
              c("branch"),
              options.branches.map((b) => ({ value: b.id, label: b.name })),
            )
          : null}
        {scopeField(
          "serviceId",
          t("service"),
          options.services.map((s) => ({
            value: s.id,
            label: locale === "en" ? (s.nameEn ?? s.nameAr) : s.nameAr,
          })),
        )}
        {scopeField(
          "providerId",
          c("provider"),
          options.providers.map((p) => ({ value: p.id, label: p.name })),
        )}
        <Input
          type="date"
          dir="ltr"
          label={c("date")}
          value={date}
          onChange={(event) =>
            onChange((current) =>
              withBookingScope(current, { date: event.target.value }),
            )
          }
        />
        {slotScope === null ? (
          <p className="text-muted">{t("pickScope")}</p>
        ) : slotsQuery.isPending ? (
          <Loading label={base("services.loading")} rows={1} />
        ) : slotsQuery.isError ? (
          <ErrorState
            title={t("retryTimes")}
            retryLabel={c("retry")}
            onRetry={() => void slotsQuery.refetch()}
          />
        ) : offered.length === 0 ? (
          <p role="status">{t("noSlots")}</p>
        ) : (
          <Choice
            legend={t("freeTimes")}
            options={offered.map((slot) => ({
              value: slot.startsAt,
              label: <Code>{formatCairoTime(slot.startsAt, locale)}</Code>,
            }))}
            value={booking.startsAt ?? ""}
            onChange={(value) =>
              onChange((current) => withBookingSlot(current, value))
            }
          />
        )}
        {conflict ? (
          <p role="alert" className="text-danger">
            {t("slotTaken")}
          </p>
        ) : null}
        {book.isError && !conflict ? (
          <p role="alert" className="text-danger">
            {base(receptionErrorKey(book.error))}
          </p>
        ) : null}
        <Button
          type="submit"
          size="big"
          disabled={bookingRequest(booking, offered) === null || book.isPending}
        >
          {t("book")}
        </Button>
      </form>
    </div>
  )
}
