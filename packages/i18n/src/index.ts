import ar from "./ar.json" with { type: "json" }
import en from "./en.json" with { type: "json" }

export type Locale = "ar" | "en"
export type Direction = "rtl" | "ltr"
export type TranslationKey = keyof typeof ar | keyof typeof en
export type Dictionary = Readonly<Record<TranslationKey, string>>

export const DEFAULT_LOCALE: Locale = "ar"

const DIRECTIONS: Readonly<Record<Locale, Direction>> = {
  ar: "rtl",
  en: "ltr",
}

// Each dictionary is checked against the union of both key sets, so a key
// missing from either language is a compile-time error.
const DICTIONARIES: Readonly<Record<Locale, Dictionary>> = { ar, en }

export function direction(locale: Locale): Direction {
  return DIRECTIONS[locale]
}

export function translate(locale: Locale, key: TranslationKey): string {
  return DICTIONARIES[locale][key]
}
