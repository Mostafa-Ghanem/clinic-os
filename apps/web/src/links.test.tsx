import { describe, expect, it } from "vitest"
import {
  APP_CLINIC,
  hrefsOf,
  renderApp,
  routeExists,
  signedInClient,
} from "./test-app.tsx"

const PATIENT = "018f0f0f-0000-7000-8000-00000000a001"

describe("links between staff screens", () => {
  it.each(["/app", "/reception"])(
    "leads from %s to every section the role may open, and no dead one",
    async (path) => {
      const hrefs = hrefsOf(await renderApp(path, signedInClient("secretary")))
      const base = `/reception/clinics/${APP_CLINIC}`
      expect(hrefs).toEqual(
        expect.arrayContaining([
          `${base}/appointments`,
          `${base}/waiting-room`,
          `${base}/cashbox`,
          `${base}/quick-pay`,
          "/reception/patients",
        ]),
      )
      // One link to the patients, not one per address.
      expect(hrefs).not.toContain("/app/patients")
      expect(hrefs.some((href) => href.endsWith("/settings"))).toBe(false)
      expect(hrefs.filter((href) => !routeExists(href))).toEqual([])
    },
  )

  it("marks the open section, and offers the clinic's own sections elsewhere", async () => {
    const day = await renderApp(`/app/clinics/${APP_CLINIC}/home`)
    expect(day).toMatch(
      new RegExp(`href="/app/clinics/${APP_CLINIC}/home" aria-current="page"`),
    )
    expect(day.match(/aria-current="page"/g)).toHaveLength(1)
    const other = await renderApp(`/app/clinics/${PATIENT}/home`)
    expect(other).toContain("هذه الصفحة تخص عيادة لا تعمل فيها")
    expect(hrefsOf(other)).toContain(`/app/clinics/${APP_CLINIC}/home`)
  })

  it("answers an unknown address in Arabic with a way back", async () => {
    const markup = await renderApp("/app/nothing-here")
    expect(markup).toContain("الصفحة غير موجودة")
    expect(markup).toContain('href="/app"')
    expect(markup.match(/<h1/g)).toHaveLength(1)
  })
})
