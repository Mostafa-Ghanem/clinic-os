import { translate } from "@clinic-os/i18n"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import {
  STAFF_SESSION_QUERY_KEY,
  type StaffSession,
} from "../clinic-session.tsx"
import { patientDetailKey } from "../features/patients/file.tsx"
import { makeRouter } from "../router.tsx"
import {
  APP_CLINIC,
  hrefsOf,
  signedInClient as ownerClient,
  renderApp,
  routeExists,
} from "../test-app.tsx"
import { healthScopeKey, laneNav } from "./patients.tsx"

const ID = "018f0f0f-0000-7000-8000-00000000a001"
const OTHER_ID = "018f0f0f-0000-7000-8000-00000000a002"
const CONSENT = "018f0f0f-0000-7000-8000-00000000b001"
const CLINIC = "018f0f0f-0000-7000-8000-00000000c001"

// A signed-in owner with one clinic, so the session renders the selected clinic.
function signedInClient(): QueryClient {
  const client = new QueryClient()
  const session: StaffSession = {
    userId: "018f0f0f-0000-7000-8000-00000000d001",
    clinicIds: [CLINIC],
    memberships: [
      { clinicId: CLINIC, clinicName: "Synthetic Clinic A", role: "owner" },
    ],
  }
  client.setQueryData(STAFF_SESSION_QUERY_KEY, session)
  return client
}

async function renderPath(path: string, locale: "en" | "ar"): Promise<string> {
  const history = createMemoryHistory({ initialEntries: [path] })
  const router = makeRouter(locale, history, { uiDemo: false })
  await router.load()
  return renderToStaticMarkup(
    <QueryClientProvider client={signedInClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
}

function matchedRouteIds(path: string): string[] {
  const history = createMemoryHistory({ initialEntries: [path] })
  const router = makeRouter("ar", history, { uiDemo: false })
  return router.matchRoutes(path).map((match) => match.routeId)
}

describe("patient lane navigation", () => {
  it("links patients from both shells for roles that may read patients", () => {
    expect(laneNav("ar", { clinicId: "clinic-a", role: "secretary" })).toEqual([
      expect.objectContaining({ shell: "app", href: "/app/patients" }),
      expect.objectContaining({
        shell: "reception",
        href: "/reception/patients",
      }),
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

describe("consent print page", () => {
  it.each(["en", "ar"] as const)(
    "prints without the app chrome in locale %s",
    async (locale) => {
      const markup = await renderPath(
        `/app/patients/${ID}/consents/${CONSENT}/print`,
        locale,
      )
      expect(markup).toContain(`lang="${locale}"`)
      expect(markup).not.toContain("staff-tabs")
      expect(markup).not.toContain(translate(locale, "account.menu"))
      expect(markup).not.toContain('id="main-content"')
      expect(markup).not.toContain("site-header")
      expect(markup).not.toContain("skip-link")
      expect(markup).not.toContain("Synthetic Clinic A")
    },
  )

  it("keeps the sections, account and header on the normal consents page", async () => {
    const markup = await renderPath(`/app/patients/${ID}/consents`, "en")
    expect(markup).toContain("staff-tabs")
    expect(markup).toContain(translate("en", "account.menu"))
    expect(markup).toContain("site-header")
  })
})

describe("health draft scope", () => {
  it("changes with the patient and with the clinic", () => {
    expect(healthScopeKey(CLINIC, ID)).not.toBe(
      healthScopeKey(CLINIC, OTHER_ID),
    )
    expect(healthScopeKey(CLINIC, ID)).not.toBe(
      healthScopeKey("018f0f0f-0000-7000-8000-00000000c002", ID),
    )
  })
})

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

describe("patient file tabs", () => {
  it.each(["app", "reception"])(
    "has no dead tab on the owner's patient file under /%s",
    async (shell) => {
      const client = ownerClient("owner")
      client.setQueryData(patientDetailKey(APP_CLINIC, ID), {
        id: ID,
        fullName: "مريض تجريبي",
        sex: "male",
        birthDate: null,
        phoneE164: null,
        nationalId: null,
        address: null,
        bloodGroup: null,
        emergencyContact: null,
      })
      const hrefs = hrefsOf(await renderApp(`/${shell}/patients/${ID}`, client))
      expect(hrefs).toContain(`/${shell}/patients/${ID}/access`)
      expect(hrefs.filter((href) => !routeExists(href))).toEqual([])
    },
  )
})
