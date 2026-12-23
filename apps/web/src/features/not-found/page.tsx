import type { Locale } from "@clinic-os/i18n"
import { direction, featureTranslator } from "@clinic-os/i18n"
import ar from "./ar.json" with { type: "json" }
import en from "./en.json" with { type: "json" }

const t = featureTranslator(ar, en)

export function NotFoundPage({ locale }: { readonly locale: Locale }) {
  return (
    <main
      className="mx-auto max-w-xl space-y-4 p-6 text-start"
      lang={locale}
      dir={direction(locale)}
    >
      <h1 className="text-2xl font-semibold">{t(locale, "title")}</h1>
      <p>{t(locale, "help")}</p>
      <a className="inline-flex min-h-11 items-center underline" href="/app">
        {t(locale, "home")}
      </a>
    </main>
  )
}
