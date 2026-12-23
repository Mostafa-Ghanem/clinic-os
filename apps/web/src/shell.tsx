import type { Locale, TranslationKey } from "@clinic-os/i18n"
import { direction, translate } from "@clinic-os/i18n"
import type { ReactNode } from "react"
import { useEffect, useState } from "react"

export type Section = "doctor" | "reception" | "booking"

type ShellProps = {
  locale: Locale
  section: Section
  children?: ReactNode
}

const SECTION_TITLES: Readonly<Record<Section, TranslationKey>> = {
  doctor: "app.doctor",
  reception: "app.reception",
  booking: "app.booking",
}

export function Shell({ locale, section, children }: ShellProps) {
  const [activeLocale, setActiveLocale] = useState(locale)
  const title = translate(activeLocale, SECTION_TITLES[section])

  useEffect(() => {
    document.documentElement.lang = activeLocale
    document.documentElement.dir = direction(activeLocale)
    document.title = title
  }, [activeLocale, title])

  return (
    <div
      className="page-shell"
      lang={activeLocale}
      dir={direction(activeLocale)}
    >
      <a className="skip-link" href="#main-content">
        {translate(activeLocale, "app.skipToContent")}
      </a>
      <header className="site-header">
        <div className="site-header__inner">
          <a className="brand" href="/app">
            {translate(activeLocale, "app.name")}
          </a>
          <div className="language-control">
            <label htmlFor="language-select">
              {translate(activeLocale, "app.language")}
            </label>
            <select
              id="language-select"
              value={activeLocale}
              onChange={(event) =>
                setActiveLocale(
                  event.currentTarget.value === "en" ? "en" : "ar",
                )
              }
            >
              <option value="ar">{translate(activeLocale, "app.ar")}</option>
              <option value="en">{translate(activeLocale, "app.en")}</option>
            </select>
          </div>
        </div>
      </header>
      <main className="main-content" id="main-content" tabIndex={-1}>
        <h1>{title}</h1>
        {children}
      </main>
    </div>
  )
}
