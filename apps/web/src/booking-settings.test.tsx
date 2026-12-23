import { readdirSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import { bookingSettingsQueryKey } from "./features/booking-settings/page.tsx"
import { APP_CLINIC, renderApp, signedInClient } from "./test-app.tsx"

describe("booking settings route", () => {
  it("shows the selected clinic's settings and readable Arabic", async () => {
    const client = signedInClient("owner")
    client.setQueryData(bookingSettingsQueryKey(APP_CLINIC), {
      slug: "synthetic-clinic",
      depositCapability: false,
      published: false,
      publicBio: null,
      bookingMode: "instant",
      depositPiastres: 0,
      remindersEnabled: false,
      reminderChannel: "chat",
      smsFallback: false,
      templates: [],
    })
    const markup = await renderApp("/app/booking-settings", client)
    expect(markup).toContain('name="published"')
    expect(markup).toContain("قوالب الرسائل")
  })

  // UTF-8 Arabic that was read as Windows-1252 and saved again.
  it("has no damaged Arabic in any web source file", () => {
    const root = fileURLToPath(new URL(".", import.meta.url))
    const damaged = readdirSync(root, { recursive: true, encoding: "utf8" })
      .filter((name) => /\.(json|tsx?)$/.test(name) && !name.includes(".test."))
      .filter((name) =>
        /[ØÙ][\u0080-\u00ff\u0160-\u02dc\u2013-\u2122]/.test(
          readFileSync(`${root}/${name}`, "utf8"),
        ),
      )
    expect(damaged).toEqual([])
  })
})
