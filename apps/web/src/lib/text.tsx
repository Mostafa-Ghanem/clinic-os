import type { Locale } from "@clinic-os/i18n"
import type { ReactNode } from "react"
import {
  formatCairoDate,
  formatCairoDateTime,
  formatCairoTime,
  formatCalendarDate,
} from "./client.ts"

const FORMATS = {
  date: formatCairoDate,
  time: formatCairoTime,
  dateTime: formatCairoDateTime,
  // For "2026-12-24", a day with no time, such as a birth date.
  calendar: formatCalendarDate,
} as const

export type LocalDateProps = {
  readonly locale: Locale
  readonly value: string
  readonly format?: keyof typeof FORMATS | undefined
}

// Cairo time in the reader's language, isolated so its Arabic words keep their
// order next to numbers and names. Never put it inside Code.
export function LocalDate({ locale, value, format = "date" }: LocalDateProps) {
  return (
    <time dateTime={value} className="[unicode-bidi:isolate]">
      {FORMATS[format](value, locale)}
    </time>
  )
}

// Phone numbers, booking codes and other identifiers read left to right in
// both languages.
export function Code({ children }: { readonly children: ReactNode }) {
  return <bdi dir="ltr">{children}</bdi>
}
