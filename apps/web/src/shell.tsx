import type { Locale, TranslationKey } from "@clinic-os/i18n"
import { direction, translate } from "@clinic-os/i18n"
import type { ReactNode } from "react"
import { useEffect, useState } from "react"
import { saveLocale } from "./locale.ts"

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

// Screens read the language once, when the page loads, so a saved choice
// reloads the page. Without storage only the frame can change.
function changeLocale(next: Locale, showFrameIn: (locale: Locale) => void) {
  if (saveLocale(next)) window.location.reload()
  else showFrameIn(next)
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
                changeLocale(
                  event.currentTarget.value === "en" ? "en" : "ar",
                  setActiveLocale,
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
        <div className="old-layout">
          <h1 className="text-2xl">{title}</h1>
          {children}
        </div>
      </main>
    </div>
  )
}
