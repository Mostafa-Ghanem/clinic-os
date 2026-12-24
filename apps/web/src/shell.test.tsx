import { DEFAULT_LOCALE, translate } from "@clinic-os/i18n"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { createMemoryHistory } from "@tanstack/react-router"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { makeRouter } from "./router.tsx"
import type { Section } from "./shell.tsx"
import { Shell } from "./shell.tsx"
import { signedInClient } from "./test-app.tsx"

const SECTIONS: readonly Section[] = [
  "doctor",
  "reception",
  "booking",
  "account",
]

function render(locale: "ar" | "en", section: Section, client: QueryClient) {
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <Shell locale={locale} section={section}>
        <h1>page-title</h1>
      </Shell>
    </QueryClientProvider>,
  )
}

describe("route shells", () => {
  it.each(SECTIONS)(
    "frames the Arabic %s section in RTL and leaves the main heading to the page",
    (section) => {
      const markup = render("ar", section, new QueryClient())
      expect(markup).toContain('lang="ar" dir="rtl"')
      expect(markup).toContain(translate("ar", "app.skipToContent"))
      expect(markup).toContain('id="main-content"')
      expect(markup.match(/<h1/g)).toHaveLength(1)
      expect(markup).toContain('lang="en"')
      expect(markup).toContain(translate("ar", "account.dark"))
    },
  )

  it("frames the English reception section in LTR", () => {
    const markup = render("en", "reception", new QueryClient())
    expect(markup).toContain('lang="en" dir="ltr"')
    expect(markup).toContain("Skip to content")
  })

  it("shows staff sections and the account only on staff pages", () => {
    for (const section of SECTIONS) {
      const markup = render("en", section, signedInClient())
      const staff = section === "doctor" || section === "reception"
      expect(markup.includes('aria-label="Account"')).toBe(staff)
      expect(markup.includes("Synthetic Clinic A")).toBe(staff)
      expect(markup.includes('aria-label="Main sections"')).toBe(staff)
    }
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
