import { DEFAULT_LOCALE, type Locale } from "@clinic-os/i18n"

const STORAGE_KEY = "clinic.locale"

type LocaleStore = Pick<Storage, "getItem" | "setItem">

// Storage can be blocked by the browser; the language then falls back to Arabic.
function browserStore(): LocaleStore | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage
  } catch {
    return null
  }
}

export function savedLocale(
  store: LocaleStore | null = browserStore(),
): Locale {
  try {
    return store?.getItem(STORAGE_KEY) === "en" ? "en" : DEFAULT_LOCALE
  } catch {
    return DEFAULT_LOCALE
  }
}

/** Returns false when the choice could not be kept for the next page load. */
export function saveLocale(
  locale: Locale,
  store: LocaleStore | null = browserStore(),
): boolean {
  try {
    store?.setItem(STORAGE_KEY, locale)
    return store !== null
  } catch {
    return false
  }
}

// The document language that main.tsx sets before the router mounts.
export function documentLocale(): Locale {
  return typeof document !== "undefined" &&
    document.documentElement.lang === "en"
    ? "en"
    : DEFAULT_LOCALE
}
