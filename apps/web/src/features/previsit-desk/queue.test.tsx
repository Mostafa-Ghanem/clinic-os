import type { Patient } from "@clinic-os/shared/patients"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { previsitUrl } from "./link-dialog.tsx"
import {
  compareDetails,
  initiallyTicked,
  PrevisitQueuePanel,
} from "./queue.tsx"

const CLINIC = "0195f2a0-6c1d-7a00-8000-0000000000c1"

const patient: Patient = {
  id: "0195f2a0-6c1d-7a00-8000-0000000000e1",
  fullName: "مريض تجريبي",
  sex: "unknown",
  birthDate: null,
  phoneE164: "+201001234567",
  nationalId: null,
  address: "عنوان قديم",
  bloodGroup: "A+",
  emergencyContact: null,
  createdAt: "2026-01-07T07:00:00.000Z",
  updatedAt: "2026-01-07T07:00:00.000Z",
}

describe("pre-visit review", () => {
  const rows = compareDetails("ar", patient, {
    fullName: "مريض تجريبي",
    sex: "female",
    address: "عنوان جديد",
    bloodGroup: "A+",
  })

  it("shows old beside new and never ticks a replacement", () => {
    expect(rows.find((row) => row.field === "address")).toMatchObject({
      current: "عنوان قديم",
      submitted: "عنوان جديد",
      same: false,
    })
    // Only the empty field starts ticked.
    expect(initiallyTicked(rows)).toEqual(["sex"])
  })

  it("builds the patient link from the fragment", () => {
    expect(previsitUrl("https://clinic.test", "abc.def")).toBe(
      "https://clinic.test/previsit#abc.def",
    )
  })

  it("asks nothing for a role without patients:read", () => {
    const client = new QueryClient()
    const markup = renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <PrevisitQueuePanel
          locale="ar"
          clinicId={CLINIC}
          staffRole="accountant"
        />
      </QueryClientProvider>,
    )
    expect(markup).toBe("")
  })
})
