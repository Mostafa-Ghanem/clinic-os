import { featureTranslator, type Locale, translate } from "@clinic-os/i18n"
import * as booking from "@clinic-os/shared/booking"
import { cairoDate } from "@clinic-os/shared/free-slots"
import { Button } from "@clinic-os/ui/controls"
import { useQuery } from "@tanstack/react-query"
import { useEffect, useState } from "react"
import arMessages from "./ar.json" with { type: "json" }
import { BookingConfirmation, type BookingSummary } from "./confirm.tsx"
import { clearDraft, loadDraft, type SavedBooking, saveDraft } from "./draft.ts"
import enMessages from "./en.json" with { type: "json" }
import { BookingManage } from "./manage.tsx"
import {
  BookingPicker,
  bookingSteps,
  bookingSummary,
  eligibleProviders,
  getPublicClinic,
  getPublicSlots,
  onlyId,
  type PickerNotice,
  pickerCatalogKey,
  pickerSlotsKey,
  StepProgress,
} from "./picker.tsx"

const t = featureTranslator(arMessages, enMessages)

export interface BookingPageProps {
  readonly locale: Locale
  readonly slug: string
}

const clinicOptions = (slug: string) => ({
  queryKey: pickerCatalogKey(slug),
  queryFn: ({ signal }: { signal: AbortSignal }) =>
    getPublicClinic(slug, signal),
  retry: false,
})
const useClinic = (slug: string) => useQuery(clinicOptions(slug)).data

// The clinic's name in the page header, once it is known.
export function BookingBrand({
  slug,
  fallback,
}: {
  readonly slug: string
  readonly fallback: string
}) {
  const clinic = useClinic(slug)
  return (
    <span className="brand text-pri">
      <span className="line-clamp-2">{clinic?.name ?? fallback}</span>
    </span>
  )
}

const noIds = {
  date: "",
  branchId: "",
  serviceId: "",
  providerId: "",
  startsAt: "",
}

// The task is the one main heading, on every step.
function BookingHeading({ locale, slug }: BookingPageProps) {
  const clinic = useClinic(slug)
  return clinic === undefined ? null : (
    <header className="mx-auto mb-4 w-full max-w-xl">
      <h1 className="text-2xl">{t(locale, "heading")}</h1>
      {clinic.publicBio ? (
        <p className="text-muted">{clinic.publicBio}</p>
      ) : null}
    </header>
  )
}

// Checks a saved draft against what the clinic offers now. Choices that are
// gone are dropped, so the picker asks that question again.
export function checkDraft(
  saved: SavedBooking,
  clinic: booking.PublicClinic,
  today: string,
) {
  const next = { ...saved }
  const has = (rows: readonly { readonly id: string }[], id: string) =>
    rows.some((row) => row.id === id)
  if (next.branchId && !has(clinic.branches, next.branchId)) next.branchId = ""
  if (next.serviceId && !has(clinic.services, next.serviceId))
    next.serviceId = next.providerId = ""
  if (
    next.providerId &&
    !has(eligibleProviders(clinic, next.serviceId), next.providerId)
  )
    next.providerId = ""
  // A day the slots query would refuse could never be retried successfully.
  const day = booking.publicSlotsQuerySchema.shape.date.safeParse(next.date)
  if (!day.success || next.date < today) next.date = today
  const changed =
    next.branchId !== saved.branchId ||
    next.serviceId !== saved.serviceId ||
    next.providerId !== saved.providerId ||
    (saved.date !== "" && next.date !== saved.date)
  next.branchId ||= onlyId(clinic.branches)
  next.providerId ||= onlyId(eligibleProviders(clinic, next.serviceId))
  const complete = next.branchId && next.serviceId && next.providerId
  if (changed || !complete) next.startsAt = ""
  const dropped = changed || (saved.startsAt !== "" && next.startsAt === "")
  const notice: PickerNotice | undefined = dropped
    ? "restoreChanged"
    : undefined
  return { draft: next, notice }
}

// A restore is judged only on answers fetched after the page asked for them;
// a cached one may still offer a taken time or quote old prices. A failed
// request counts as fetched, so success is required as well.
export const isFresh = (query: {
  readonly isFetchedAfterMount: boolean
  readonly isFetching: boolean
  readonly isSuccess: boolean
}) => query.isSuccess && query.isFetchedAfterMount && !query.isFetching

export const restoreSlotsOptions = (
  slug: string,
  query: Parameters<typeof pickerSlotsKey>[1],
) => ({
  queryKey: pickerSlotsKey(slug, query),
  queryFn: ({ signal }: { signal: AbortSignal }) =>
    getPublicSlots(slug, query, signal),
  retry: false,
  refetchOnMount: "always" as const,
})

export const freshSlots = (query: {
  readonly isFetchedAfterMount: boolean
  readonly isFetching: boolean
  readonly isSuccess: boolean
  readonly data: booking.PublicSlotsResponse | undefined
}) => (isFresh(query) ? query.data?.available : undefined)

export function startNewBooking(slug: string) {
  clearDraft(slug)
}

// The last check: the chosen time must still be free.
export function restoreTime(
  draft: SavedBooking,
  clinic: booking.PublicClinic,
  available: booking.PublicSlotsResponse["available"],
  locale: Locale,
) {
  return available.some((row) => row.startsAt === draft.startsAt)
    ? bookingSummary(clinic, draft, locale)
    : undefined
}

export function BookingPage(props: BookingPageProps) {
  return <BookingFlow key={props.slug} {...props} />
}

function BookingFlow({ locale, slug }: BookingPageProps) {
  // Read once: non-null until the saved booking has been checked.
  const [saved, setSaved] = useState(() => loadDraft(slug))
  const [notice, setNotice] = useState<PickerNotice | undefined>(undefined)
  const [summary, setSummary] = useState<BookingSummary | null>(null)
  const [resume, setResume] = useState<BookingSummary | undefined>(undefined)
  const [receipt, setReceipt] = useState<booking.PublicBookingReceipt | null>(
    null,
  )
  const catalog = useQuery({
    ...clinicOptions(slug),
    refetchOnMount: "always",
  })
  const clinic = catalog.data
  const total = clinic === undefined ? 0 : bookingSteps(clinic).length

  const checked =
    saved && clinic && isFresh(catalog)
      ? checkDraft(saved, clinic, cairoDate(new Date().toISOString()))
      : undefined
  const wanted = checked?.draft.startsAt ? checked.draft : undefined
  const slots = useQuery({
    ...restoreSlotsOptions(slug, { ...noIds, ...wanted, slug }),
    enabled: wanted !== undefined,
  })
  const available = freshSlots(slots)

  useEffect(() => {
    if (!checked || !clinic || (wanted && !available)) return
    const restored =
      wanted && available
        ? restoreTime(wanted, clinic, available, locale)
        : undefined
    saveDraft(slug, {
      ...checked.draft,
      startsAt: restored?.startsAt ?? "",
    })
    setSummary(restored ?? null)
    setNotice(wanted && !restored ? "restoreSlot" : checked.notice)
    setSaved(null)
  }, [checked, clinic, wanted, available, locale, slug])

  // The request a restore is stuck on, if one failed. With nothing cached the
  // picker reports the catalog failure itself.
  const failed =
    saved && clinic && catalog.isError && !catalog.isFetching
      ? catalog
      : saved && wanted && slots.isError
        ? slots
        : undefined

  const step = failed ? (
    <div className="mx-auto w-full max-w-xl space-y-3">
      <p role="alert">{translate(locale, "errors.internal")}</p>
      <Button onClick={() => void failed.refetch()}>
        {t(locale, "retry")}
      </Button>
    </div>
  ) : saved && clinic ? (
    <p role="status" className="mx-auto w-full max-w-xl">
      {translate(locale, "services.loading")}
    </p>
  ) : receipt && summary ? (
    <BookingManage
      locale={locale}
      slug={slug}
      receipt={receipt}
      summary={summary}
      onReceipt={setReceipt}
      onNewBooking={() => {
        startNewBooking(slug)
        setReceipt(null)
        setSummary(null)
        setResume(undefined)
      }}
    />
  ) : summary ? (
    <BookingConfirmation
      locale={locale}
      slug={slug}
      summary={summary}
      onReceipt={setReceipt}
      onReselect={(reason) => {
        saveDraft(slug, { startsAt: "" })
        setNotice(reason)
        setResume(summary)
        setSummary(null)
      }}
    />
  ) : (
    <BookingPicker
      locale={locale}
      slug={slug}
      resume={resume}
      notice={notice}
      onSelectSlot={(next) => {
        setNotice(undefined)
        setSummary(next)
      }}
    />
  )

  return (
    <>
      <BookingHeading locale={locale} slug={slug} />
      {summary && !receipt && total > 0 ? (
        <div className="mb-4">
          <StepProgress locale={locale} current={total} total={total} />
        </div>
      ) : null}
      {step}
    </>
  )
}
