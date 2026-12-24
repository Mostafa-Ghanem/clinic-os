import type { Locale } from "@clinic-os/i18n"
import type { PublicBookingReceipt } from "@clinic-os/shared/booking"
import { useQuery } from "@tanstack/react-query"
import { useState } from "react"
import { BookingConfirmation, type BookingSummary } from "./confirm.tsx"
import { BookingManage } from "./manage.tsx"
import { BookingPicker, getPublicClinic, pickerCatalogKey } from "./picker.tsx"

export interface BookingPageProps {
  readonly locale: Locale
  readonly slug: string
}

// The clinic's name is the one main heading, on every step.
function ClinicHeading({ slug }: { readonly slug: string }) {
  const clinic = useQuery({
    queryKey: pickerCatalogKey(slug),
    queryFn: ({ signal }) => getPublicClinic(slug, signal),
    retry: false,
  }).data
  return clinic === undefined ? null : (
    <header className="mx-auto mb-4 w-full max-w-xl">
      <h1 className="text-2xl">{clinic.name}</h1>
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
      <ClinicHeading slug={slug} />
      {step}
    </>
  )
}
