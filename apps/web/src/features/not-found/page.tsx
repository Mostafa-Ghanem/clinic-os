import type { Locale } from "@clinic-os/i18n"
import { featureTranslator } from "@clinic-os/i18n"
import { Shell } from "../../shell.tsx"
import ar from "./ar.json" with { type: "json" }
import en from "./en.json" with { type: "json" }

const t = featureTranslator(ar, en)

// Patients can land here from a wrong booking link, so it asks for no session.
export function NotFoundPage({ locale }: { readonly locale: Locale }) {
  return (
    <Shell locale={locale} section="account" layout="page">
      <section data-gate="" className="grid gap-4 text-start">
        <h1 className="text-2xl">{t(locale, "title")}</h1>
        <p>{t(locale, "help")}</p>
        <a
          className="inline-flex min-h-11 items-center font-semibold underline"
          href="/app"
        >
          {t(locale, "home")}
        </a>
      </section>
    </Shell>
  )
}
