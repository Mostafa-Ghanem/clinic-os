import { DEFAULT_LOCALE, featureTranslator } from "@clinic-os/i18n"
import { createMemoryHistory } from "@tanstack/react-router"
import { describe, expect, it } from "vitest"
import cashboxAr from "../features/cashbox/ar.json" with { type: "json" }
import cashboxEn from "../features/cashbox/en.json" with { type: "json" }
import { staffNameOf } from "../features/cashbox/page.tsx"
import { makeRouter } from "../router.tsx"
import { laneNav } from "./billing.tsx"

const cashboxT = featureTranslator(cashboxAr, cashboxEn)

const CLINIC = "018f0f0f-0000-7000-8000-0000000c1001"
const PATIENT = "018f0f0f-0000-7000-8000-0000000c2001"

describe("billing lane navigation", () => {
  it("offers cashbox and quick pay to the owner under the clinic URL", () => {
    const links = laneNav(DEFAULT_LOCALE, { clinicId: CLINIC, role: "owner" })
    expect(links.map((link) => link.href)).toEqual([
      `/reception/clinics/${CLINIC}/cashbox`,
      `/reception/clinics/${CLINIC}/quick-pay`,
    ])
    expect(links.every((link) => link.shell === "reception")).toBe(true)
  })

  it("offers only the cashbox to a branch manager, who can read but not write", () => {
    const links = laneNav(DEFAULT_LOCALE, {
      clinicId: CLINIC,
      role: "branch_manager",
    })
    expect(links.map((link) => link.href)).toEqual([
      `/reception/clinics/${CLINIC}/cashbox`,
    ])
  })

  it("offers no billing link to a doctor", () => {
    expect(
      laneNav(DEFAULT_LOCALE, { clinicId: CLINIC, role: "doctor" }),
    ).toEqual([])
  })
})

describe("billing lane routes", () => {
  it.each([
    [
      `/reception/clinics/${CLINIC}/cashbox`,
      "/reception/clinics/$clinicId/cashbox",
    ],
    [
      `/reception/clinics/${CLINIC}/quick-pay`,
      "/reception/clinics/$clinicId/quick-pay",
    ],
    [
      `/reception/clinics/${CLINIC}/billing/patients/${PATIENT}`,
      "/reception/clinics/$clinicId/billing/patients/$patientId",
    ],
  ])("matches %s and keeps the clinic route param", (url, routeId) => {
    const history = createMemoryHistory({ initialEntries: [url] })
    const router = makeRouter(DEFAULT_LOCALE, history, { uiDemo: false })
    const matches = router.matchRoutes(url)
    expect(matches.map((match) => match.routeId)).toContain(routeId)
    expect(matches.at(-1)?.params).toMatchObject({ clinicId: CLINIC })
  })

  it.each([
    [`/app/patients/${PATIENT}/billing`, "/app/patients/$patientId/billing"],
    [
      `/reception/patients/${PATIENT}/billing`,
      "/reception/patients/$patientId/billing",
    ],
  ])("matches patient tab %s without a clinic in the URL", (url, routeId) => {
    const history = createMemoryHistory({ initialEntries: [url] })
    const router = makeRouter(DEFAULT_LOCALE, history, { uiDemo: false })
    const matches = router.matchRoutes(url)
    expect(matches.map((match) => match.routeId)).toContain(routeId)
    expect(matches.at(-1)?.params).toMatchObject({ patientId: PATIENT })
  })
})

describe("cashbox staff names", () => {
  it("shows the neutral label when the staff directory is empty or failed", () => {
    expect(
      staffNameOf([], CLINIC, cashboxT(DEFAULT_LOCALE, "unknownStaff")),
    ).toBe("موظف غير معروف")
    expect(staffNameOf([], CLINIC, cashboxT("en", "unknownStaff"))).toBe(
      "Unknown employee",
    )
  })

  it("uses the directory name when the user is listed", () => {
    expect(
      staffNameOf(
        [{ userId: CLINIC, name: "مالك", active: true }],
        CLINIC,
        cashboxT(DEFAULT_LOCALE, "unknownStaff"),
      ),
    ).toBe("مالك")
  })
})
