import type { Locale } from "@clinic-os/i18n"
import { direction, featureTranslator, translate } from "@clinic-os/i18n"
import * as booking from "@clinic-os/shared/booking"
import { cairoDate } from "@clinic-os/shared/free-slots"
import { Button, Input } from "@clinic-os/ui/controls"
import { useQuery } from "@tanstack/react-query"
import type { ReactNode } from "react"
import { createElement, useEffect, useRef, useState } from "react"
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
type Step = "branch" | "service" | "provider" | "time"
type Choice = {
  readonly id: string
  readonly label: string
  readonly detail?: ReactNode
}
type Props = {
  readonly locale: Locale
  readonly slug: string
  readonly onSelectSlot?: (summary: BookingSummary) => void
  // Set when the patient comes back to pick another time.
  readonly resume?: BookingSummary | undefined
  // The chosen time was taken while the patient was typing.
  readonly notice?: "slotTaken" | undefined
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

const frameClass = "mx-auto w-full max-w-xl space-y-4"
function Frame({ locale, children }: { locale: Locale; children: ReactNode }) {
  return createElement(
    "section",
    { lang: locale, dir: direction(locale), className: frameClass },
    children,
  )
}

const CARD = "rounded-xl border border-line bg-surface p-4"
// A full-width answer: the whole row is the button.
const ANSWER = "w-full justify-between py-3 text-start"

function Choices({
  items,
  onPick,
}: {
  readonly items: readonly Choice[]
  readonly onPick: (id: string) => void
}) {
  return (
    <ul className="grid gap-2">
      {items.map((item) => (
        <li key={item.id}>
          <Button
            variant="secondary"
            className={ANSWER}
            onClick={() => onPick(item.id)}
          >
            <span>{item.label}</span>
            {item.detail}
          </Button>
        </li>
      ))}
    </ul>
  )
}

export function BookingPicker({
  locale,
  slug,
  onSelectSlot,
  resume,
  notice,
}: Props) {
  const [stored, setStored] = useState<Selection>(() =>
    resume === undefined
      ? emptyPickerSelection(slug)
      : {
          slug,
          date: cairoDate(resume.startsAt),
          branchId: resume.branchId,
          serviceId: resume.serviceId,
          providerId: resume.providerId,
          startsAt: "",
        },
  )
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
  // A question with one possible answer is not asked.
  const only = (rows: readonly { readonly id: string }[]) =>
    rows.length === 1 ? (rows[0]?.id ?? "") : ""
  const branchId = clinic?.branches.some((row) => row.id === current.branchId)
    ? current.branchId
    : only(clinic?.branches ?? [])
  const providerId = providers.some((row) => row.id === current.providerId)
    ? current.providerId
    : only(providers)
  const selection = { ...current, branchId, providerId }
  const ready = Boolean(branchId && service && providerId)
  const step: Step = !branchId
    ? "branch"
    : !service
      ? "service"
      : !providerId
        ? "provider"
        : "time"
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
  // Focus follows the next question, but the page does not steal it on load.
  const question = useRef<HTMLHeadingElement>(null)
  const answered = useRef(false)
  useEffect(() => {
    if (step && answered.current) question.current?.focus()
  }, [step])
  const answer = (patch: Partial<Selection>) => {
    answered.current = true
    set(patch)
  }

  if (!clinic)
    return (
      <Frame locale={locale}>
        {catalog.isPending ? null : (
          <h1 className="text-2xl">{translate(locale, "app.booking")}</h1>
        )}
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
  const serviceName = (row: booking.PublicClinic["services"][number]) =>
    locale === "en" ? (row.nameEn ?? row.nameAr) : row.nameAr
  const price = (piastres: number) => (
    <bdi dir="ltr">{formatEgp(piastres, locale)}</bdi>
  )
  const branch = clinic.branches.find((row) => row.id === branchId)
  const provider = providers.find((row) => row.id === providerId)
  // Each answered question stays in view, with a way to change it.
  const done: {
    key: Key
    value: string
    clear: Partial<Selection> | null
  }[] = []
  if (step !== "branch" && branch)
    done.push({
      key: "branch",
      value: branch.name,
      clear:
        clinic.branches.length > 1
          ? { branchId: "", serviceId: "", providerId: "" }
          : null,
    })
  if (service && branch)
    done.push({
      key: "service",
      value: serviceName(service),
      clear: { serviceId: "", providerId: "" },
    })
  if (step === "time" && provider)
    done.push({
      key: "provider",
      value: provider.name,
      clear: providers.length > 1 ? { providerId: "" } : null,
    })
  const questions: Record<Step, Key> = {
    branch: "askBranch",
    service: "askService",
    provider: "askProvider",
    time: "askTime",
  }

  const pickTime = (startsAt: string) => {
    if (!branch || !provider || !service) return
    onSelectSlot?.({
      clinicName: clinic.name,
      branchId: branch.id,
      branchName: branch.name,
      providerId: provider.id,
      providerName: provider.name,
      serviceId: service.id,
      serviceName: serviceName(service),
      durationMin: service.durationMin,
      pricePiastres: service.pricePiastres,
      depositPiastres: clinic.depositPiastres,
      startsAt,
    })
  }

  return (
    <Frame locale={locale}>
      {(!clinic.branches.length || !clinic.services.length) && (
        <p role="status">{translate(locale, "services.empty")}</p>
      )}
      {notice === undefined ? null : (
        <p
          role="alert"
          className="rounded-lg bg-warn-soft px-4 py-3 font-semibold text-warn"
        >
          {t(locale, notice)}
        </p>
      )}
      {done.length > 0 ? (
        <dl className={`${CARD} divide-y divide-line py-1`}>
          {done.map((row) => (
            <div key={row.key} className="flex items-center gap-3 py-1">
              <dt className="text-sm text-muted">{t(locale, row.key)}</dt>
              <dd className="m-0 min-h-11 flex-1 content-center font-semibold">
                {row.value}
              </dd>
              {row.clear === null ? null : (
                <dd className="m-0">
                  <Button
                    variant="ghost"
                    className="underline"
                    onClick={() => answer(row.clear ?? {})}
                  >
                    {t(locale, "change")}
                    <span className="sr-only"> {t(locale, row.key)}</span>
                  </Button>
                </dd>
              )}
            </div>
          ))}
        </dl>
      ) : null}
      {clinic.branches.length && clinic.services.length ? (
        <div className={`${CARD} space-y-3`}>
          <h2 ref={question} tabIndex={-1} className="text-xl font-semibold">
            {t(locale, questions[step])}
          </h2>
          {step === "branch" ? (
            <Choices
              items={clinic.branches.map((row) => ({
                id: row.id,
                label: row.name,
              }))}
              onPick={(id) => answer({ branchId: id, providerId: "" })}
            />
          ) : null}
          {step === "service" ? (
            <Choices
              items={clinic.services.map((row) => ({
                id: row.id,
                label: serviceName(row),
                detail: (
                  <span className="flex-none text-sm font-normal text-muted">
                    <bdi dir="ltr">{row.durationMin}</bdi>{" "}
                    {t(locale, "minutes")} · {price(row.pricePiastres)}
                  </span>
                ),
              }))}
              onPick={(id) => answer({ serviceId: id, providerId: "" })}
            />
          ) : null}
          {step === "provider" ? (
            providers.length === 0 ? (
              <p role="status">{t(locale, "noDoctor")}</p>
            ) : (
              <Choices
                items={providers.map((row) => ({
                  id: row.id,
                  label: row.name,
                }))}
                onPick={(id) => answer({ providerId: id })}
              />
            )
          ) : null}
          {step === "time" ? (
            <>
              <Input
                type="date"
                dir="ltr"
                label={t(locale, "date")}
                min={cairoDate(new Date().toISOString())}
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
                <fieldset className="m-0 border-0 p-0">
                  <legend className="mb-2 text-[0.9375rem] font-semibold">
                    {t(locale, "time")}
                  </legend>
                  <div className="grid grid-cols-[repeat(auto-fill,minmax(7.5rem,1fr))] gap-2">
                    {slots.map((row) => (
                      <Button
                        key={row.startsAt}
                        variant="secondary"
                        className="px-2"
                        onClick={() => pickTime(row.startsAt)}
                      >
                        <bdi dir="ltr">
                          {slotLabel(row.startsAt, row.endsAt, locale)}
                        </bdi>
                      </Button>
                    ))}
                  </div>
                </fieldset>
              ) : null}
            </>
          ) : null}
        </div>
      ) : null}
      {clinic.depositPiastres === 0 ? null : (
        <p className="text-muted">
          {t(locale, "deposit")}: {price(clinic.depositPiastres)}
        </p>
      )}
    </Frame>
  )
}
