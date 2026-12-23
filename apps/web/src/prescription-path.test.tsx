import { describe, expect, it } from "vitest"
import { patientDetailKey } from "./features/patients/file.tsx"
import { prescriptionKey } from "./features/prescriptions/editor.tsx"
import {
  APP_CLINIC,
  hrefsOf,
  renderApp,
  routeExists,
  signedInClient,
} from "./test-app.tsx"

const PATIENT = "018f0f0f-0000-7000-8000-00000000a001"
const VISIT = "018f0f0f-0000-7000-8000-00000000a004"
const visit = `/app/patients/${PATIENT}/visits/${VISIT}`

function seededClient() {
  const client = signedInClient("doctor")
  client.setQueryData(patientDetailKey(APP_CLINIC, PATIENT), {
    id: PATIENT,
    fullName: "مريض تجريبي",
    sex: "male",
    birthDate: null,
    phoneE164: null,
  })
  client.setQueryData(prescriptionKey(APP_CLINIC, PATIENT, VISIT), {
    updatedAt: "2026-12-24T08:00:00.000Z",
    visitAt: "2026-12-24T08:00:00.000Z",
    providerId: "018f0f0f-0000-7000-8000-00000000a002",
    branchId: null,
    items: [],
    checks: [],
    advice: null,
    nextVisitDate: null,
  })
  return client
}

describe("visit to prescription to print", () => {
  it("links each step to the next one", async () => {
    const fromVisit = hrefsOf(await renderApp(visit, seededClient()))
    expect(fromVisit).toContain(`${visit}/prescription`)
    const editor = await renderApp(`${visit}/prescription`, seededClient())
    expect(hrefsOf(editor)).toContain(`${visit}/prescription/print`)
    expect(routeExists(`${visit}/prescription/print`)).toBe(true)
  })

  it("prints the visit date in reading order", async () => {
    const markup = await renderApp(
      `${visit}/prescription/print`,
      seededClient(),
    )
    expect(markup).toContain("ديسمبر")
    // Forcing a whole Arabic date left to right puts the day after the year.
    expect(markup).not.toMatch(/dir="ltr"[^>]*>[^<]*ديسمبر/)
  })

  it("prints without the app header, clinic picker or sign-out", async () => {
    const markup = await renderApp(
      `${visit}/prescription/print`,
      seededClient(),
    )
    expect(markup).not.toContain("site-header")
    expect(markup).not.toContain('id="staff-clinic"')
    expect(hrefsOf(markup)).toContain(`${visit}/prescription`)
  })
})
