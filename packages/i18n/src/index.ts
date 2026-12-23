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

export type FeatureMessages<K extends string> = Readonly<Record<K, string>>

export type FeatureTranslator<K extends string> = (
  locale: Locale | undefined,
  key: K,
) => string

// Feature authors pass their paired ar.json and en.json. An undefined locale
// resolves to DEFAULT_LOCALE. Parity and blank-value checks run once here.
export function featureTranslator<K extends string>(
  ar: FeatureMessages<K>,
  en: FeatureMessages<K>,
): FeatureTranslator<K> {
  const arEntries = Object.entries(ar)
  const enKeys = new Set(Object.keys(en))
  if (
    arEntries.length !== enKeys.size ||
    arEntries.some(([key]) => !enKeys.has(key))
  ) {
    throw new Error("Feature translation keys must match in ar and en")
  }
  for (const dictionary of [ar, en]) {
    for (const value of Object.values<string>(dictionary)) {
      if (value.trim() === "") {
        throw new Error("Feature translation values must not be blank")
      }
    }
  }
  const dictionaries: Readonly<Record<Locale, FeatureMessages<K>>> = { ar, en }
  return (locale, key) => {
    const dictionary = dictionaries[locale ?? DEFAULT_LOCALE]
    if (!Object.hasOwn(dictionary, key)) {
      throw new Error("Unknown feature translation key")
    }
    return dictionary[key]
  }
}
