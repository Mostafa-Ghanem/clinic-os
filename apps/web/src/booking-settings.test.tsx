import { readdirSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { QueryClientProvider } from "@tanstack/react-query"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import {
  BookingSettingsPage,
  bookingSettingsQueryKey,
} from "./features/booking-settings/page.tsx"
import { APP_CLINIC, renderApp, signedInClient } from "./test-app.tsx"

const settings = {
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
}

let probeArguments = 0
function Probe(...args: unknown[]) {
  probeArguments = args.length
  return null
}

describe("booking settings route", () => {
  it("shows the selected clinic's settings and readable Arabic", async () => {
    const client = signedInClient("owner")
    client.setQueryData(bookingSettingsQueryKey(APP_CLINIC), settings)
    const markup = await renderApp("/app/booking-settings", client)
    expect(markup).toContain('name="published"')
    expect(markup).toContain("قوالب الرسائل")
  })

  // There is no DOM here to replay loading then loaded, which is where calling
  // the editor as a function crashed. React passes a component two arguments;
  // a plain call passes one.
  it("mounts the template editor as a component of its own", () => {
    const client = signedInClient("owner")
    client.setQueryData(bookingSettingsQueryKey(APP_CLINIC), settings)
    renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <BookingSettingsPage
          locale="ar"
          clinicId={APP_CLINIC}
          templateEditor={Probe}
        />
      </QueryClientProvider>,
    )
    expect(probeArguments).toBe(2)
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
