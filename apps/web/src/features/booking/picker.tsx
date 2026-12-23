import type { Locale } from "@clinic-os/i18n"
import { direction, featureTranslator, translate } from "@clinic-os/i18n"
import * as booking from "@clinic-os/shared/booking"
import { cairoDate } from "@clinic-os/shared/free-slots"
import { Button, Input, Select, type SelectProps } from "@clinic-os/ui/controls"
import { useQuery } from "@tanstack/react-query"
import type { ReactNode } from "react"
import { createElement, useState } from "react"
import {
  apiRequest,
  formatCairoTime,
  formatEgp,
  type ResponseSchema,
} from "../../lib/client.ts"
import arMessages from "./ar.json" with { type: "json" }
import type { BookingSummary } from "./confirm.tsx"
import enMessages from "./en.json" with { type: "json" }

const t = featureTranslator(arMessages, enMessages)
type Key = keyof typeof arMessages
type Selection = booking.PublicSlotsQuery & {
  readonly slug: string
  readonly startsAt: string
}
type Field = Omit<SelectProps, "label" | "chooseLabel"> & { label: Key }
type Props = {
  readonly locale: Locale
  readonly slug: string
  readonly onSelectSlot?: (summary: BookingSummary) => void
}

export const pickerCatalogKey = (slug: string) =>
  ["public-booking", slug, "catalog"] as const
export const pickerSlotsKey = (slug: string, s: Selection) =>
  [slug, s.date, s.branchId, s.serviceId, s.providerId] as const
const blank = { branchId: "", serviceId: "", providerId: "", startsAt: "" }
export const emptyPickerSelection = (
  slug: string,
  now = new Date(),
): Selection => ({ slug, date: cairoDate(now.toISOString()), ...blank })
export const eligibleProviders = (
  clinic: booking.PublicClinic,
  serviceId: string,
) =>
  clinic.providers.filter((row) =>
    clinic.services
      .find((item) => item.id === serviceId)
      ?.providerIds.includes(row.id),
  )
export const noSlots = (
  selected: boolean,
  loading: boolean,
  failed: boolean,
  count: number,
) => selected && !loading && !failed && count === 0
export const slotLabel = (a: string, b: string, locale: Locale) =>
  `${formatCairoTime(a, locale)}–${formatCairoTime(b, locale)}`

function envelope<T>(schema: ResponseSchema<T>): ResponseSchema<T> {
  return {
    parse(value) {
      if (typeof value !== "object" || value === null || !("data" in value))
        throw new TypeError("Invalid booking response")
      return schema.parse(value.data)
    },
  }
}
const publicPath = (slug: string) =>
  `/v1/public/clinics/${encodeURIComponent(booking.publicClinicSlugSchema.parse(slug))}`
export const getPublicClinic = (slug: string, signal?: AbortSignal) =>
  apiRequest(publicPath(slug), envelope(booking.publicClinicSchema), { signal })
// The caller may pass a whole picker selection; only the query fields are sent.
export const getPublicSlots = (
  slug: string,
  { date, branchId, providerId, serviceId }: booking.PublicSlotsQuery,
  signal?: AbortSignal,
) =>
  apiRequest(
    `${publicPath(slug)}/slots?${new URLSearchParams(booking.publicSlotsQuerySchema.parse({ date, branchId, providerId, serviceId }))}`,
    envelope(booking.publicSlotsResponseSchema),
    { signal },
  )

const frameClass = "mx-auto w-full max-w-xl space-y-4 px-4 py-4"
function Frame({ locale, children }: { locale: Locale; children: ReactNode }) {
  return createElement(
    "section",
    { lang: locale, dir: direction(locale), className: frameClass },
    children,
  )
}

export function BookingPicker({ locale, slug, onSelectSlot }: Props) {
  const [stored, setStored] = useState(() => emptyPickerSelection(slug))
  if (stored.slug !== slug) setStored(emptyPickerSelection(slug))
  const current = stored.slug === slug ? stored : emptyPickerSelection(slug)
  const catalog = useQuery({
    queryKey: pickerCatalogKey(slug),
    queryFn: ({ signal }) => getPublicClinic(slug, signal),
    retry: false,
  })
  const clinic = catalog.data
  const service = clinic?.services.find((row) => row.id === current.serviceId)
  const providers = clinic ? eligibleProviders(clinic, current.serviceId) : []
  const branchId = clinic?.branches.some((row) => row.id === current.branchId)
    ? current.branchId
    : ""
  const providerId = providers.some((row) => row.id === current.providerId)
    ? current.providerId
    : ""
  const selection = { ...current, branchId, providerId }
  const ready = Boolean(branchId && service && providerId)
  const query = useQuery({
    queryKey: pickerSlotsKey(slug, selection),
    queryFn: ({ signal }) => getPublicSlots(slug, selection, signal),
    enabled: ready,
    retry: false,
  })
  const slots = query.data?.available ?? []
  const loading = ready && query.isPending
  const failed = ready && query.isError
  const empty = noSlots(ready, query.isPending, query.isError, slots.length)
  const set = (patch: Partial<Selection>) =>
    setStored({ ...selection, ...patch, startsAt: "" })

  if (!clinic)
    return (
      <Frame locale={locale}>
        <p role={catalog.isPending ? "status" : "alert"}>
          {catalog.isPending
            ? translate(locale, "services.loading")
            : t(locale, "unavailable")}
        </p>
        {!catalog.isPending ? (
          <Button onClick={() => void catalog.refetch()}>
            {t(locale, "retry")}
          </Button>
        ) : null}
      </Frame>
    )
  const fields: Field[] = [
    {
      label: "branch",
      value: branchId,
      options: clinic.branches.map((row) => ({
        value: row.id,
        label: row.name,
      })),
      onChange: (event) =>
        set({ branchId: event.target.value, providerId: "" }),
    },
    {
      label: "service",
      value: current.serviceId,
      options: clinic.services.map((row) => ({
        value: row.id,
        label: locale === "en" ? (row.nameEn ?? row.nameAr) : row.nameAr,
      })),
      onChange: (event) =>
        set({ serviceId: event.target.value, providerId: "" }),
    },
    {
      label: "provider",
      value: providerId,
      options: providers.map((row) => ({ value: row.id, label: row.name })),
      disabled: !service,
      onChange: (event) => set({ providerId: event.target.value }),
    },
  ]
  return (
    <Frame locale={locale}>
      <h1 className="text-xl font-semibold">{clinic.name}</h1>
      {clinic.publicBio ? <p>{clinic.publicBio}</p> : null}
      {(!clinic.branches.length || !clinic.services.length) && (
        <p role="status">{translate(locale, "services.empty")}</p>
      )}
      {fields.map(({ label, ...field }) => (
        <Select
          key={label}
          {...field}
          label={t(locale, label)}
          chooseLabel={translate(locale, "ui.choose")}
        />
      ))}
      {service ? (
        <p>
          {translate(locale, "services.duration")}:{" "}
          <bdi dir="ltr">{service.durationMin}</bdi> ·{" "}
          {translate(locale, "services.price")}:{" "}
          <bdi dir="ltr">{formatEgp(service.pricePiastres, locale)}</bdi>
        </p>
      ) : null}
      <p>
        {t(locale, "deposit")}:{" "}
        <bdi dir="ltr">{formatEgp(clinic.depositPiastres, locale)}</bdi>
      </p>
      <Input
        type="date"
        dir="ltr"
        label={t(locale, "date")}
        value={selection.date}
        onChange={(event) => set({ date: event.target.value })}
      />
      {loading ? (
        <p role="status">{translate(locale, "services.loading")}</p>
      ) : null}
      {failed ? (
        <p role="alert">
          {translate(locale, "errors.internal")}{" "}
          <Button onClick={() => void query.refetch()}>
            {t(locale, "retry")}
          </Button>
        </p>
      ) : null}
      {empty ? <p role="status">{t(locale, "noSlots")}</p> : null}
      {ready && !loading && !failed && !empty ? (
        <Select
          label={t(locale, "time")}
          chooseLabel={translate(locale, "ui.choose")}
          options={slots.map((row) => ({
            value: row.startsAt,
            label: slotLabel(row.startsAt, row.endsAt, locale),
          }))}
          value={selection.startsAt}
          onChange={(event) =>
            setStored({ ...selection, startsAt: event.target.value })
          }
        />
      ) : null}
      {onSelectSlot && ready && service && selection.startsAt ? (
        <Button
          type="button"
          onClick={() => {
            const branch = clinic.branches.find((row) => row.id === branchId)
            const provider = providers.find((row) => row.id === providerId)
            if (!branch || !provider) return
            onSelectSlot({
              clinicName: clinic.name,
              branchId: branch.id,
              branchName: branch.name,
              providerId: provider.id,
              providerName: provider.name,
              serviceId: service.id,
              serviceName:
                locale === "en"
                  ? (service.nameEn ?? service.nameAr)
                  : service.nameAr,
              durationMin: service.durationMin,
              pricePiastres: service.pricePiastres,
              depositPiastres: clinic.depositPiastres,
              startsAt: selection.startsAt,
            })
          }}
        >
          {translate(locale, "app.booking")}
        </Button>
      ) : null}
    </Frame>
  )
}
