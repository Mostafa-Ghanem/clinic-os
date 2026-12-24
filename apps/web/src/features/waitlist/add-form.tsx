import type { Locale, TranslationKey } from "@clinic-os/i18n"
import { featureTranslator, translate } from "@clinic-os/i18n"
import type { AppointmentBookingOptions } from "@clinic-os/shared/appointments"
import { cairoDate } from "@clinic-os/shared/free-slots"
import {
  WAITLIST_MAX_RANGE_DAYS,
  type WaitlistCreate,
  waitlistCreateSchema,
} from "@clinic-os/shared/waitlist"
import { Choice } from "@clinic-os/ui/choice"
import { Combobox } from "@clinic-os/ui/combobox"
import { Button, Input, Select } from "@clinic-os/ui/controls"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { type FormEvent, useState } from "react"
import { ApiError } from "../../lib/client.ts"
import { Code } from "../../lib/text.tsx"
import { searchPatients } from "../scheduling/reception/booking.ts"
import { addToWaitlist, waitlistKey } from "./api.ts"
import arMessages from "./ar.json" with { type: "json" }
import enMessages from "./en.json" with { type: "json" }

const waitlistT = featureTranslator(arMessages, enMessages)
type Key = keyof typeof arMessages

type Picked = {
  readonly id: string
  readonly name: string
  readonly phone: string | null
}

export function lastAllowedDay(dateFrom: string): string {
  const day = new Date(Date.parse(dateFrom) + WAITLIST_MAX_RANGE_DAYS * 864e5)
  return Number.isNaN(day.getTime()) ? "" : day.toISOString().slice(0, 10)
}

export function AddForm({
  locale,
  clinicId,
  options,
  now,
  onAdded,
}: {
  readonly locale: Locale
  readonly clinicId: string
  readonly options: AppointmentBookingOptions["data"]
  readonly now: string
  readonly onAdded: (name: string) => void
}) {
  const queryClient = useQueryClient()
  const t = (key: Key) => waitlistT(locale, key)
  const base = (key: TranslationKey) => translate(locale, key)
  const today = cairoDate(now)
  const [query, setQuery] = useState("")
  const [patient, setPatient] = useState<Picked | null>(null)
  const sole = (list: readonly { readonly id: string }[]) =>
    list.length === 1 ? (list[0]?.id ?? "") : ""
  const [providerId, setProvider] = useState(() => sole(options.providers))
  const [branchId, setBranch] = useState(() => sole(options.branches))
  const [serviceId, setService] = useState(() => sole(options.services))
  const [dateFrom, setFrom] = useState(today)
  const [dateTo, setTo] = useState(today)
  const search = query.trim()

  const searchQuery = useQuery({
    queryKey: ["patients", clinicId, "search", search],
    queryFn: ({ signal }) => searchPatients(clinicId, search, signal),
    enabled: search !== "",
  })
  const matches = searchQuery.data?.data ?? []

  const request = waitlistCreateSchema.safeParse({
    patientId: patient?.id,
    providerId,
    branchId,
    serviceId,
    dateFrom,
    dateTo,
  })

  const add = useMutation({
    mutationFn: (body: WaitlistCreate) => addToWaitlist(clinicId, body),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: waitlistKey(clinicId) })
      onAdded(patient?.name ?? "")
    },
  })

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (request.success && !add.isPending && dateTo >= today) {
      add.mutate(request.data)
    }
  }

  function errorText(error: unknown): string {
    if (error instanceof ApiError && error.status === 409) return t("already")
    return base(
      error instanceof ApiError ? error.messageKey : "errors.internal",
    )
  }

  function field(
    legend: string,
    value: string,
    set: (next: string) => void,
    choices: readonly { readonly value: string; readonly label: string }[],
  ) {
    return choices.length <= 6 ? (
      <Choice legend={legend} options={choices} value={value} onChange={set} />
    ) : (
      <Select
        label={legend}
        chooseLabel={base("ui.choose")}
        options={choices}
        value={value}
        onChange={(event) => set(event.target.value)}
      />
    )
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      {patient === null ? (
        <Combobox
          label={t("patient")}
          placeholder={t("patientPlaceholder")}
          query={query}
          onQueryChange={setQuery}
          options={matches.map((match) => ({
            id: match.id,
            label: match.fullName,
            // Offers travel by message, so a phone number is required.
            detail: match.phoneE164 ?? t("noPhone"),
            disabled: match.phoneE164 === null,
          }))}
          onPick={(id) => {
            const match = matches.find((row) => row.id === id)
            if (match === undefined) return
            setPatient({
              id,
              name: match.fullName,
              phone: match.phoneE164,
            })
            setQuery("")
          }}
          emptyLabel={search === "" ? t("patientPlaceholder") : t("noMatch")}
          busyLabel={
            search !== "" && searchQuery.isFetching ? t("searching") : undefined
          }
        />
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-sunken px-4 py-2">
          <p className="font-semibold">
            {patient.name} <Code>{patient.phone ?? ""}</Code>
          </p>
          <Button variant="secondary" onClick={() => setPatient(null)}>
            {t("changePatient")}
          </Button>
        </div>
      )}
      {searchQuery.isError ? (
        <p role="alert" className="text-danger">
          {errorText(searchQuery.error)}
        </p>
      ) : null}
      {field(
        t("service"),
        serviceId,
        setService,
        options.services.map((s) => ({
          value: s.id,
          label: locale === "en" ? (s.nameEn ?? s.nameAr) : s.nameAr,
        })),
      )}
      {field(
        t("doctor"),
        providerId,
        setProvider,
        options.providers.map((p) => ({ value: p.id, label: p.name })),
      )}
      {options.branches.length === 1
        ? null
        : field(
            t("branch"),
            branchId,
            setBranch,
            options.branches.map((b) => ({ value: b.id, label: b.name })),
          )}
      <div className="grid gap-3 sm:grid-cols-2">
        <Input
          type="date"
          dir="ltr"
          label={t("from")}
          min={today}
          value={dateFrom}
          onChange={(event) => {
            setFrom(event.target.value)
            if (dateTo < event.target.value) setTo(event.target.value)
          }}
        />
        <Input
          type="date"
          dir="ltr"
          label={t("to")}
          min={dateFrom}
          max={lastAllowedDay(dateFrom)}
          value={dateTo}
          onChange={(event) => setTo(event.target.value)}
        />
      </div>
      <p className="text-sm text-muted">{t("rangeHint")}</p>
      {add.isError ? (
        <p role="alert" className="text-danger">
          {errorText(add.error)}
        </p>
      ) : null}
      <Button
        type="submit"
        size="big"
        disabled={!request.success || dateTo < today || add.isPending}
      >
        {t("addSubmit")}
      </Button>
    </form>
  )
}
