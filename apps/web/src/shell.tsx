import type { Locale, TranslationKey } from "@clinic-os/i18n"
import { direction, translate } from "@clinic-os/i18n"
import { Button } from "@clinic-os/ui/controls"
import { Icon } from "@clinic-os/ui/icons"
import type { ReactNode } from "react"
import { useEffect, useState } from "react"
import { saveLocale } from "./locale.ts"
import {
  AccountMenu,
  StaffSearch,
  StaffTabs,
  useSelectedMembership,
} from "./staff-bar.tsx"
import { toggleTheme } from "./theme.ts"

export type Section = "doctor" | "reception" | "booking" | "account"

type ShellProps = {
  locale: Locale
  section: Section
  // "panel" is the old layout: the whole screen on one white panel. A screen
  // moves to "page" when it is redesigned.
  layout?: "panel" | "page" | undefined
  // For a page that can change language without reloading.
  onLocale?: ((next: Locale) => void) | undefined
  // Patients see the clinic's own name in place of the product's.
  brand?: ReactNode
  children?: ReactNode
}

const SECTION_TITLES: Readonly<Record<Section, TranslationKey>> = {
  doctor: "app.doctor",
  reception: "app.reception",
  booking: "app.booking",
  account: "app.name",
}

// Screens read the language once, when the page loads, so a saved choice
// reloads the page. Without storage only the frame can change.
function changeLocale(next: Locale, showFrameIn: (locale: Locale) => void) {
  if (saveLocale(next)) window.location.reload()
  else showFrameIn(next)
}

function StaffBrand({ locale }: { readonly locale: Locale }) {
  const clinic = useSelectedMembership()
  return (
    <a className="brand" href="/app">
      <span className="line-clamp-2">
        {clinic?.clinicName ?? translate(locale, "app.name")}
      </span>
    </a>
  )
}

function ThemeButton({ locale }: { readonly locale: Locale }) {
  const [dark, setDark] = useState(
    () =>
      typeof document !== "undefined" &&
      document.documentElement.dataset.theme === "dark",
  )
  return (
    <Button
      variant="ghost"
      size="icon"
      aria-label={translate(locale, dark ? "account.light" : "account.dark")}
      onClick={() => {
        toggleTheme()
        setDark(!dark)
      }}
    >
      <Icon name="theme" />
    </Button>
  )
}

// The page owns its one main heading; the frame has none.
export function Shell({
  locale,
  section,
  layout = "panel",
  onLocale,
  brand,
  children,
}: ShellProps) {
  const [activeLocale, setActiveLocale] = useState(locale)
  const title = translate(activeLocale, SECTION_TITLES[section])
  const other: Locale = activeLocale === "ar" ? "en" : "ar"
  // Patients and invited people have no staff session to ask for.
  const staff = section === "doctor" || section === "reception"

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
          {staff ? (
            <StaffBrand locale={activeLocale} />
          ) : (
            (brand ?? (
              <span className="brand">
                {translate(activeLocale, "app.name")}
              </span>
            ))
          )}
          {staff ? <StaffTabs locale={activeLocale} /> : null}
          {staff ? <StaffSearch locale={activeLocale} /> : null}
          <Button
            variant="ghost"
            lang={other}
            className={staff ? "flex-none" : "flex-none wide:ms-auto"}
            onClick={() => {
              if (onLocale === undefined) {
                changeLocale(other, setActiveLocale)
                return
              }
              saveLocale(other)
              setActiveLocale(other)
              onLocale(other)
            }}
          >
            {/* Each language is named in itself, for whoever needs it. */}
            {translate(other, other === "ar" ? "app.ar" : "app.en")}
          </Button>
          <ThemeButton locale={activeLocale} />
          {staff ? <AccountMenu locale={activeLocale} /> : null}
        </div>
      </header>
      <main className="main-content" id="main-content" tabIndex={-1}>
        {layout === "page" ? (
          children
        ) : (
          <div className="old-layout">{children}</div>
        )}
      </main>
    </div>
  )
}
