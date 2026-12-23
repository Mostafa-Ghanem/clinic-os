import { translate } from "@clinic-os/i18n"
import { createMemoryHistory } from "@tanstack/react-router"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { makeRouter } from "../router.tsx"
import { UiDemo } from "./ui-demo.tsx"

describe("local UI component gallery (SSR)", () => {
  it("renders the Arabic RTL heading, labelled controls, table, dialog and toast triggers", () => {
    const markup = renderToStaticMarkup(<UiDemo locale="ar" />)

    expect(markup).toContain('lang="ar" dir="rtl"')
    expect(markup).toContain(`>${translate("ar", "ui.demo")}</h1>`)
    expect(markup).toContain(`>${translate("ar", "ui.name")}</label>`)
    expect(markup).toContain(`>${translate("ar", "ui.select")}</label>`)
    expect(markup).toContain(`>${translate("ar", "services.save")}</button>`)
    expect(markup).toContain("<fieldset")
    expect(markup).toContain(`>${translate("ar", "ui.day")}</label>`)
    expect(markup).toContain("<table")
    expect(markup).toContain(
      `>${translate("ar", "services.consultation")}</td>`,
    )
    expect(markup).toContain('aria-haspopup="dialog"')
    expect(markup).toContain(`>${translate("ar", "ui.open")}</button>`)
    expect(markup).toContain(`>${translate("ar", "ui.ok")}</button>`)
  })

  it("renders the English gallery in LTR without Arabic heading text", () => {
    const markup = renderToStaticMarkup(<UiDemo locale="en" />)

    expect(markup).toContain('lang="en" dir="ltr"')
    expect(markup).toContain(`>${translate("en", "ui.demo")}</h1>`)
    expect(markup).not.toContain(translate("ar", "ui.demo"))
  })
})

describe("/dev/ui registration flag", () => {
  it("registers /dev/ui when the flag is enabled", () => {
    const history = createMemoryHistory({ initialEntries: ["/dev/ui"] })
    const router = makeRouter("ar", history, { uiDemo: true })

    expect(
      router.matchRoutes("/dev/ui").map((match) => match.routeId),
    ).toContain("/dev/ui")
  })

  it("omits /dev/ui entirely when the flag is disabled", () => {
    const history = createMemoryHistory({ initialEntries: ["/dev/ui"] })
    const router = makeRouter("ar", history, { uiDemo: false })

    expect(
      router.matchRoutes("/dev/ui").map((match) => match.routeId),
    ).not.toContain("/dev/ui")
    expect(Object.keys(router.routesById)).not.toContain("/dev/ui")
  })
})
