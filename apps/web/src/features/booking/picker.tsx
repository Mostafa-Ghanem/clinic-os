import type { Locale } from "@clinic-os/i18n"
import { direction, featureTranslator, translate } from "@clinic-os/i18n"
import * as booking from "@clinic-os/shared/booking"
import { cairoDate } from "@clinic-os/shared/free-slots"
import { Button, Input } from "@clinic-os/ui/controls"
import { Icon } from "@clinic-os/ui/icons"
import { useQuery } from "@tanstack/react-query"
import type { ReactNode } from "react"
import { createElement, useEffect, useRef, useState } from "react"
import {
  apiRequest,
  formatCairoTime12,
  formatEgp,
  type ResponseSchema,
} from "../../lib/client.ts"
import arMessages from "./ar.json" with { type: "json" }
import type { BookingSummary } from "./confirm.tsx"
import { loadDraft, saveDraft } from "./draft.ts"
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
  // slotTaken: the time went while the patient was typing. The others explain
  // why a refreshed page came back to an earlier question.
  readonly notice?: PickerNotice | undefined
}
export type PickerNotice = "slotTaken" | "restoreSlot" | "restoreChanged"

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
// The start is what a patient comes for; the service already says how long.
export const slotLabel = (startsAt: string, locale: Locale) =>
  formatCairoTime12(startsAt, locale)

// A question with one possible answer is not asked.
export const onlyId = (rows: readonly { readonly id: string }[]) =>
  rows.length === 1 ? (rows[0]?.id ?? "") : ""
const localName = (
  row: booking.PublicClinic["services"][number],
  locale: Locale,
) => (locale === "en" ? (row.nameEn ?? row.nameAr) : row.nameAr)

// Undefined when the clinic no longer offers one of the choices.
export function bookingSummary(
  clinic: booking.PublicClinic,
  ids: Pick<Selection, "branchId" | "serviceId" | "providerId" | "startsAt">,
  locale: Locale,
): BookingSummary | undefined {
  const branch = clinic.branches.find((row) => row.id === ids.branchId)
  const service = clinic.services.find((row) => row.id === ids.serviceId)
  const provider = eligibleProviders(clinic, ids.serviceId).find(
    (row) => row.id === ids.providerId,
  )
  if (!branch || !service || !provider) return undefined
  return {
    clinicName: clinic.name,
    branchId: branch.id,
    branchName: branch.name,
    providerId: provider.id,
    providerName: provider.name,
    serviceId: service.id,
    serviceName: localName(service, locale),
    durationMin: service.durationMin,
    pricePiastres: service.pricePiastres,
    depositPiastres: clinic.depositPiastres,
    startsAt: ids.startsAt,
  }
}

// The questions this clinic asks, then the patient's own details.
export function bookingSteps(clinic: booking.PublicClinic) {
  const steps: (Step | "details")[] = ["service", "time", "details"]
  if (clinic.branches.length > 1) steps.unshift("branch")
  const choosesDoctor = clinic.services.some(
    (row) => eligibleProviders(clinic, row.id).length > 1,
  )
  if (choosesDoctor) steps.splice(steps.indexOf("time"), 0, "provider")
  return steps
}

export function StepProgress({
  locale,
  current,
  total,
}: {
  readonly locale: Locale
  readonly current: number
  readonly total: number
}) {
  return (
    <div className="mx-auto w-full max-w-xl space-y-1.5">
      <p className="text-sm font-semibold text-pri">
        {t(locale, "step")
          .replace("{current}", String(current))
          .replace("{total}", String(total))}
      </p>
      <div aria-hidden="true" className="flex gap-1">
        {Array.from({ length: total }, (_, index) => index + 1).map((part) => (
          <span
            key={part}
            className={`h-1.5 flex-1 rounded-full ${part <= current ? "bg-pri" : "bg-line"}`}
          />
        ))}
      </div>
    </div>
  )
}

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
const ANSWER =
  "w-full justify-between! py-3 text-start! enabled:hover:border-pri"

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
            <span className="min-w-0 flex-1">{item.label}</span>
            {item.detail}
            <Icon
              name="down"
              className="text-pri ltr:-rotate-90 rtl:rotate-90"
            />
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
  const fromDraft = (): Selection => {
    const empty = emptyPickerSelection(slug)
    const saved = loadDraft(slug)
    return saved === null
      ? empty
      : {
          slug,
          date: saved.date || empty.date,
          branchId: saved.branchId,
          serviceId: saved.serviceId,
          providerId: saved.providerId,
          startsAt: "",
        }
  }
  const [stored, setStored] = useState<Selection>(() =>
    resume === undefined
      ? fromDraft()
      : {
          slug,
          date: cairoDate(resume.startsAt),
          branchId: resume.branchId,
          serviceId: resume.serviceId,
          providerId: resume.providerId,
          startsAt: "",
        },
  )
  if (stored.slug !== slug) setStored(fromDraft())
  const current = stored.slug === slug ? stored : fromDraft()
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
    : onlyId(clinic?.branches ?? [])
  const providerId = providers.some((row) => row.id === current.providerId)
    ? current.providerId
    : onlyId(providers)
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
  const set = (patch: Partial<Selection>) => {
    const next = { ...selection, ...patch, startsAt: "" }
    setStored(next)
    const { slug: _, ...fields } = next
    saveDraft(slug, fields)
  }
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
    localName(row, locale)
  const price = (piastres: number) => (
    <bdi dir="ltr">{formatEgp(piastres, locale)}</bdi>
  )
  const branch = clinic.branches.find((row) => row.id === branchId)
  const provider = providers.find((row) => row.id === providerId)
  // Each answered question stays in view, with a way to change it.
  const done: {
    key: Key
    value: string
    detail?: ReactNode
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
      detail: price(service.pricePiastres),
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
    const summary = bookingSummary(clinic, { ...selection, startsAt }, locale)
    if (!summary) return
    const { date } = selection
    saveDraft(slug, {
      date,
      branchId,
      providerId,
      startsAt,
      serviceId: summary.serviceId,
    })
    onSelectSlot?.(summary)
  }

  const steps = bookingSteps(clinic)

  return (
    <Frame locale={locale}>
      {clinic.branches.length && clinic.services.length ? (
        <StepProgress
          locale={locale}
          current={steps.indexOf(step) + 1}
          total={steps.length}
        />
      ) : null}
      {(!clinic.branches.length || !clinic.services.length) && (
        <p role="status">{translate(locale, "services.empty")}</p>
      )}
      {notice === undefined ? null : (
        <p
          role={notice === "slotTaken" ? "alert" : "status"}
          className={
            notice === "slotTaken"
              ? "rounded-lg bg-warn-soft px-4 py-3 font-semibold text-warn"
              : "text-sm text-muted"
          }
        >
          {t(locale, notice)}
        </p>
      )}
      {done.length > 0 ? (
        <dl className={`${CARD} divide-y divide-line py-1`}>
          {done.map((row) => (
            <div key={row.key} className="flex items-center gap-3 py-1">
              <dt className="w-14 flex-none text-sm text-muted">
                {t(locale, row.key)}
              </dt>
              <dd className="m-0 min-h-11 flex-1 content-center text-start font-semibold">
                {row.value}
                {row.detail === undefined ? null : (
                  <span className="ms-2 text-sm font-normal text-muted">
                    {row.detail}
                  </span>
                )}
              </dd>
              {row.clear === null ? null : (
                <dd className="m-0">
                  <Button
                    variant="ghost"
                    className="text-pri! text-sm"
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
              <p className="text-sm text-muted">{t(locale, "detailsNext")}</p>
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
                        className="px-2 enabled:hover:border-pri"
                        onClick={() => pickTime(row.startsAt)}
                      >
                        <bdi>{slotLabel(row.startsAt, locale)}</bdi>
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
