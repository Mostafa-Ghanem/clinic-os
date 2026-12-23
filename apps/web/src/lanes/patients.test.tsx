import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { makeRouter } from "../router.tsx"
import { laneNav } from "./patients.tsx"

const ID = "018f0f0f-0000-7000-8000-00000000a001"
const CONSENT = "018f0f0f-0000-7000-8000-00000000b001"

function matchedRouteIds(path: string): string[] {
  const history = createMemoryHistory({ initialEntries: [path] })
  const router = makeRouter("ar", history, { uiDemo: false })
  return router.matchRoutes(path).map((match) => match.routeId)
}

describe("patient lane navigation", () => {
  it("links patients from both shells for roles that may read patients", () => {
    expect(laneNav("ar", { clinicId: "clinic-a", role: "secretary" })).toEqual([
      { shell: "app", href: "/app/patients", label: expect.any(String) },
      {
        shell: "reception",
        href: "/reception/patients",
        label: expect.any(String),
      },
    ])
  })

  it("shows no patient link to a role that may not read patients", () => {
    expect(laneNav("en", { clinicId: "clinic-a", role: "accountant" })).toEqual(
      [],
    )
  })
})

describe("patient lane routes", () => {
  it.each(["app", "reception"] as const)(
    "matches every patient screen under /%s",
    (shell) => {
      const base = `/${shell}/patients`
      const file = `${base}/${ID}`
      expect(matchedRouteIds(base)).toContain(`/${shell}/patients`)
      expect(matchedRouteIds(file)).toContain(`/${shell}/patients/$patientId`)
      expect(matchedRouteIds(`${file}/health`)).toContain(
        `/${shell}/patients/$patientId/health`,
      )
      expect(matchedRouteIds(`${file}/consents`)).toContain(
        `/${shell}/patients/$patientId/consents`,
      )
      expect(matchedRouteIds(`${file}/consents/${CONSENT}/print`)).toContain(
        `/${shell}/patients/$patientId/consents/$consentId/print`,
      )
      expect(matchedRouteIds(`${file}/attachments`)).toContain(
        `/${shell}/patients/$patientId/attachments`,
      )
    },
  )

  it("keeps the two shells apart", () => {
    expect(matchedRouteIds(`/app/patients/${ID}/health`)).not.toContain(
      "/reception/patients/$patientId/health",
    )
    expect(matchedRouteIds(`/reception/patients/${ID}/health`)).not.toContain(
      "/app/patients/$patientId/health",
    )
  })
})

// Not covered here: rendering the screens against live data in a browser, and
// the denied-tab case with real queries. Both are deferred to browser testing.

describe("patient lane locale", () => {
  it.each(["en", "ar"] as const)(
    "renders the patient list in the router locale %s",
    async (locale) => {
      const history = createMemoryHistory({ initialEntries: ["/app/patients"] })
      const router = makeRouter(locale, history, { uiDemo: false })
      await router.load()
      const markup = renderToStaticMarkup(
        <QueryClientProvider client={new QueryClient()}>
          <RouterProvider router={router} />
        </QueryClientProvider>,
      )
      expect(markup).toContain(`lang="${locale}"`)
    },
  )
})
