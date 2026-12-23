import type { Locale } from "@clinic-os/i18n"
import type { PublicBookingReceipt } from "@clinic-os/shared/booking"
import { useState } from "react"
import { BookingConfirmation, type BookingSummary } from "./confirm.tsx"
import { BookingManage } from "./manage.tsx"
import { BookingPicker } from "./picker.tsx"

export interface BookingPageProps {
  readonly locale: Locale
  readonly slug: string
}

export function BookingPage({ locale, slug }: BookingPageProps) {
  const [summary, setSummary] = useState<BookingSummary | null>(null)
  const [receipt, setReceipt] = useState<PublicBookingReceipt | null>(null)

  if (receipt && summary) {
    return (
      <BookingManage
        locale={locale}
        slug={slug}
        receipt={receipt}
        summary={summary}
        onReceipt={setReceipt}
        onNewBooking={() => {
          setReceipt(null)
          setSummary(null)
        }}
      />
    )
  }

  if (summary) {
    return (
      <BookingConfirmation
        locale={locale}
        slug={slug}
        summary={summary}
        onReceipt={setReceipt}
        onReselect={() => setSummary(null)}
      />
    )
  }

  return <BookingPicker locale={locale} slug={slug} onSelectSlot={setSummary} />
}
