import { featureTranslator, type Locale } from "@clinic-os/i18n"
import type { PublicBookingReceipt } from "@clinic-os/shared/booking"
import { useQuery } from "@tanstack/react-query"
import { useState } from "react"
import arMessages from "./ar.json" with { type: "json" }
import { BookingConfirmation, type BookingSummary } from "./confirm.tsx"
import enMessages from "./en.json" with { type: "json" }
import { BookingManage } from "./manage.tsx"
import {
  BookingPicker,
  bookingSteps,
  getPublicClinic,
  pickerCatalogKey,
  StepProgress,
} from "./picker.tsx"

const t = featureTranslator(arMessages, enMessages)

export interface BookingPageProps {
  readonly locale: Locale
  readonly slug: string
}

function useClinic(slug: string) {
  return useQuery({
    queryKey: pickerCatalogKey(slug),
    queryFn: ({ signal }) => getPublicClinic(slug, signal),
    retry: false,
  }).data
}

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

export function BookingPage({ locale, slug }: BookingPageProps) {
  const [summary, setSummary] = useState<BookingSummary | null>(null)
  const [resume, setResume] = useState<BookingSummary | undefined>(undefined)
  const [taken, setTaken] = useState(false)
  const [receipt, setReceipt] = useState<PublicBookingReceipt | null>(null)
  const clinic = useClinic(slug)
  const total = clinic === undefined ? 0 : bookingSteps(clinic).length

  const step =
    receipt && summary ? (
      <BookingManage
        locale={locale}
        slug={slug}
        receipt={receipt}
        summary={summary}
        onReceipt={setReceipt}
        onNewBooking={() => {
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
          setTaken(reason === "slotTaken")
          setResume(summary)
          setSummary(null)
        }}
      />
    ) : (
      <BookingPicker
        locale={locale}
        slug={slug}
        resume={resume}
        notice={taken ? "slotTaken" : undefined}
        onSelectSlot={(next) => {
          setTaken(false)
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
