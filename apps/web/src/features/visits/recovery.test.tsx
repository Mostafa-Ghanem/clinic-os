import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { VisitEditor, visitDetailKey } from "./page.tsx"

const CLINIC = "0195f2a0-6c1d-7a00-8000-0000000000c1"
const PATIENT = "0195f2a0-6c1d-7a00-8000-0000000000e1"
const VISIT = "0195f2a0-6c1d-7a00-8000-0000000000f1"
const NOW = "2026-01-07T07:00:00.000Z"

describe("a visit whose background refresh failed", () => {
  it("keeps the notes and the prescription on screen", async () => {
    const client = new QueryClient()
    const queryKey = visitDetailKey(CLINIC, PATIENT, VISIT)
    client.setQueryData(queryKey, {
      view: "full",
      id: VISIT,
      providerId: "doctor",
      providerName: "Doctor",
      appointmentId: null,
      version: 1,
      createdAt: NOW,
      updatedAt: NOW,
      vitals: {
        bpSys: null,
        bpDia: null,
        pulse: null,
        tempC: null,
        spo2: null,
        weightKg: null,
        heightCm: null,
      },
      complaint: "typed earlier",
      history: null,
      exam: null,
      plan: null,
      nextVisitDate: null,
      diagnoses: [],
    })
    await client
      .fetchQuery({
        queryKey,
        queryFn: () => Promise.reject(new Error("offline")),
        retry: false,
      })
      .catch(() => undefined)

    const markup = renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <VisitEditor
          locale="en"
          clinicId={CLINIC}
          patientId={PATIENT}
          visitId={VISIT}
          membership={{ clinicId: CLINIC, clinicName: "c", role: "owner" }}
        >
          <p>prescription here</p>
        </VisitEditor>
      </QueryClientProvider>,
    )
    expect(markup).toContain("typed earlier")
    expect(markup).toContain("prescription here")
    expect(markup).toContain("Could not refresh")
  })
})
