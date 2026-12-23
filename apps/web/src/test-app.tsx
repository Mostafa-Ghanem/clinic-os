// Test support: renders a path through the real router, lanes and session gate.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router"
import { renderToStaticMarkup } from "react-dom/server"
import {
  STAFF_SESSION_QUERY_KEY,
  type StaffRole,
  type StaffSession,
} from "./clinic-session.tsx"
import { makeRouter } from "./router.tsx"

export const APP_CLINIC = "018f0f0f-0000-7000-8000-00000000c001"

export function signedInClient(role: StaffRole = "owner"): QueryClient {
  const client = new QueryClient()
  const session: StaffSession = {
    userId: "018f0f0f-0000-7000-8000-00000000d001",
    clinicIds: [APP_CLINIC],
    memberships: [
      { clinicId: APP_CLINIC, clinicName: "Synthetic Clinic A", role },
    ],
  }
  client.setQueryData(STAFF_SESSION_QUERY_KEY, session)
  return client
}

export async function renderApp(
  path: string,
  client: QueryClient = signedInClient(),
  locale: "ar" | "en" = "ar",
): Promise<string> {
  const history = createMemoryHistory({ initialEntries: [path] })
  const router = makeRouter(locale, history, { uiDemo: false })
  await router.load()
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
}

export function hrefsOf(markup: string): string[] {
  return [...markup.matchAll(/href="(\/[^"#]*)"/g)].map((match) =>
    (match[1] ?? "").replaceAll("&amp;", "&"),
  )
}

// True when a real route, not the bare root, answers the path.
export function routeExists(path: string): boolean {
  const history = createMemoryHistory({ initialEntries: [path] })
  const router = makeRouter("ar", history, { uiDemo: false })
  const pathname = path.split("?")[0] ?? path
  const matches = router.matchRoutes(pathname)
  const last = matches.at(-1)
  return (
    last?.routeId !== "__root__" &&
    last?.pathname.replace(/(.)\/$/, "$1") === pathname
  )
}
