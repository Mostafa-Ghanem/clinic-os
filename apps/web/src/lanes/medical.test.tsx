import { translate } from "@clinic-os/i18n"
import type { Health } from "@clinic-os/shared/patient-records"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { createMemoryHistory } from "@tanstack/react-router"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import healthAr from "../features/patients/health/ar.json" with { type: "json" }
import { AllergyBanner, healthKey } from "../features/patients/health.tsx"
import { makeRouter } from "../router.tsx"

const CLINIC = "0195f2a0-6c1d-7a00-8000-0000000000c1"
const PATIENT_ID = "0195f2a0-6c1d-7a00-8000-0000000000e1"
const NOW = "2026-01-07T07:00:00.000Z"

const SEVERE_HEALTH: Health = {
  allergyStatus: "recorded",
  allergies: [
    {
      id: "0195f2a0-6c1d-7a00-8000-0000000000a2",
      substanceText: "بنسلين تجريبي",
      substanceCode: null,
      reaction: "صدمة",
      severity: "severe",
      createdAt: NOW,
    },
  ],
  conditions: [],
}

const NONE_HEALTH: Health = {
  allergyStatus: "none_known",
  allergies: [],
  conditions: [],
}

function bannerMarkup(client: QueryClient): string {
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <AllergyBanner
        clinicId={CLINIC}
        patientId={PATIENT_ID}
        locale="ar"
        membership={{ clinicId: CLINIC, clinicName: "عيادة", role: "doctor" }}
      />
    </QueryClientProvider>,
  )
}

function clientWith(health: Health | null): QueryClient {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, retryOnMount: false } },
  })
  if (health !== null) {
    client.setQueryData(healthKey(CLINIC, PATIENT_ID), health)
  }
  return client
}

const NONE_TEXT = healthAr.none
const LOADING_TEXT = translate("ar", "services.loading")

describe("medical lane routes", () => {
  it("registers visits list and editor under both patient file roots", () => {
    const router = makeRouter(
      "ar",
      createMemoryHistory({ initialEntries: ["/"] }),
      {
        uiDemo: false,
      },
    )
    const paths = Object.keys(router.routesByPath)
    for (const path of [
      "/app/patients/$patientId/visits",
      "/app/patients/$patientId/visits/$visitId",
      "/app/patients/$patientId/visits/$visitId/prescription",
      "/app/patients/$patientId/visits/$visitId/prescription/print",
      "/app/clinics/$clinicId/patients/$patientId/visits/$visitId/prescription/print",
      "/reception/patients/$patientId/visits",
      "/reception/patients/$patientId/visits/$visitId",
      "/reception/patients/$patientId/visits/$visitId/prescription",
      "/reception/patients/$patientId/visits/$visitId/prescription/print",
    ]) {
      expect(paths).toContain(path)
    }
  })
})

describe("allergy banner on the visit pages", () => {
  it("shows loading, never the no-allergies text, before the health request answers", () => {
    const markup = bannerMarkup(clientWith(null))
    expect(markup).toContain(LOADING_TEXT)
    expect(markup).not.toContain(NONE_TEXT)
  })

  it("shows recorded allergies as an alert", () => {
    const markup = bannerMarkup(clientWith(SEVERE_HEALTH))
    expect(markup).toContain('role="alert"')
    expect(markup).toContain("بنسلين تجريبي")
    expect(markup).not.toContain(NONE_TEXT)
  })

  it("shows the no-known-allergies text only when the status says so", () => {
    const markup = bannerMarkup(clientWith(NONE_HEALTH))
    expect(markup).toContain(NONE_TEXT)
    expect(markup).not.toContain('role="alert"')
  })
})
