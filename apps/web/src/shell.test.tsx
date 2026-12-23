import type { TranslationKey } from "@clinic-os/i18n"
import { DEFAULT_LOCALE, translate } from "@clinic-os/i18n"
import { createMemoryHistory } from "@tanstack/react-router"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { makeRouter } from "./router.tsx"
import type { Section } from "./shell.tsx"
import { Shell } from "./shell.tsx"

const ROUTE_SHELLS: ReadonlyArray<{
  section: Section
  titleKey: TranslationKey
}> = [
  { section: "doctor", titleKey: "app.doctor" },
  { section: "reception", titleKey: "app.reception" },
  { section: "booking", titleKey: "app.booking" },
]

describe("route shells", () => {
  it.each(ROUTE_SHELLS)(
    "renders the Arabic $section title and RTL direction",
    ({ section, titleKey }) => {
      const markup = renderToStaticMarkup(
        <Shell locale="ar" section={section} />,
      )

      expect(markup).toContain(`<h1>${translate("ar", titleKey)}</h1>`)
      expect(markup).toContain('lang="ar" dir="rtl"')
      expect(markup).toContain(translate("ar", "app.skipToContent"))
    },
  )

  it("renders the English reception title and LTR direction", () => {
    const markup = renderToStaticMarkup(
      <Shell locale="en" section="reception" />,
    )

    expect(markup).toContain("<h1>Reception</h1>")
    expect(markup).toContain('lang="en" dir="ltr"')
    expect(markup).toContain("Skip to content")
  })

  it("matches the code-based routes and booking clinic slug", () => {
    const history = createMemoryHistory({
      initialEntries: ["/book/demo-a"],
    })
    const router = makeRouter(DEFAULT_LOCALE, history)
    const bookingMatches = router.matchRoutes(history.location.pathname)

    expect(bookingMatches.map((match) => match.routeId)).toContain(
      "/book/$clinicSlug",
    )
    expect(bookingMatches.at(-1)?.params).toMatchObject({
      clinicSlug: "demo-a",
    })
    expect(router.matchRoutes("/app").map((match) => match.routeId)).toContain(
      "/app",
    )
    expect(
      router.matchRoutes("/reception").map((match) => match.routeId),
    ).toContain("/reception")
  })
})
