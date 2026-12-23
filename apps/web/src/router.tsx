/// <reference types="vite/client" />

import { type Locale, translate } from "@clinic-os/i18n"
import {
  type AnyRoute,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  type RouterHistory,
  redirect,
} from "@tanstack/react-router"
import { ClinicSession, type StaffMembership } from "./clinic-session.tsx"
import { BookingPage } from "./features/booking/page.tsx"
import { NotFoundPage } from "./features/not-found/page.tsx"
import {
  laneNav as administrationNav,
  buildAdministrationRoutes,
} from "./lanes/administration.tsx"
import { laneNav as billingNav, buildBillingRoutes } from "./lanes/billing.tsx"
import { buildMedicalRoutes, laneNav as medicalNav } from "./lanes/medical.tsx"
import {
  buildPatientsRoutes,
  laneNav as patientsNav,
} from "./lanes/patients.tsx"
import {
  buildReferenceRoutes,
  laneNav as referenceNav,
} from "./lanes/reference-services.tsx"
import {
  buildSchedulingRoutes,
  laneNav as schedulingNav,
} from "./lanes/scheduling.tsx"
import { UiDemo } from "./routes/ui-demo.tsx"
import { Shell } from "./shell.tsx"

export interface MakeRouterOptions {
  // Defaults to the Vite dev flag so /dev/ui is absent from production builds.
  readonly uiDemo?: boolean | undefined
}

type LaneShell = "app" | "reception"

// One navigation slot per lane. Each lane file owns its own registration.
const LANE_NAV = [
  patientsNav,
  schedulingNav,
  medicalNav,
  billingNav,
  administrationNav,
  referenceNav,
] as const

// Lanes that need no locale ignore the second argument.
type LaneRouteBuilder = (root: AnyRoute, locale: Locale) => readonly AnyRoute[]

const LANE_ROUTES: readonly LaneRouteBuilder[] = [
  buildPatientsRoutes,
  buildSchedulingRoutes,
  buildMedicalRoutes,
  buildBillingRoutes,
  buildAdministrationRoutes,
  buildReferenceRoutes,
] as const

function ClinicLaneNav({
  locale,
  membership,
  shell,
}: {
  locale: Locale
  membership: StaffMembership
  shell: LaneShell
}) {
  const all = LANE_NAV.flatMap((nav) => nav(locale, membership))
  const links = all.filter((link) => link.shell === shell)
  // Staff sign in on /app; this is their way to the two start pages' links.
  if (shell === "app" && all.some((link) => link.shell === "reception")) {
    links.push({
      shell,
      href: "/reception",
      label: translate(locale, "app.reception"),
    })
  }
  if (links.length === 0) {
    return null
  }
  return (
    <nav className="flex flex-wrap gap-3 text-start">
      {links.map((link) => (
        <a key={link.href} className="underline" href={link.href}>
          {link.label}
        </a>
      ))}
    </nav>
  )
}

export function makeRouter(
  locale: Locale,
  history?: RouterHistory,
  options: MakeRouterOptions = {},
) {
  const includeUiDemo = options.uiDemo ?? import.meta.env.DEV
  const rootRoute = createRootRoute({
    component: Outlet,
  })

  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    beforeLoad: () => {
      throw redirect({ to: "/app" })
    },
  })

  const appRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/app",
    component: () => (
      <Shell locale={locale} section="doctor">
        <ClinicSession
          locale={locale}
          renderSelectedClinic={(membership) => (
            <ClinicLaneNav
              locale={locale}
              membership={membership}
              shell="app"
            />
          )}
        />
      </Shell>
    ),
  })

  const receptionRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/reception",
    component: () => (
      <Shell locale={locale} section="reception">
        <ClinicSession
          locale={locale}
          renderSelectedClinic={(membership) => (
            <ClinicLaneNav
              locale={locale}
              membership={membership}
              shell="reception"
            />
          )}
        />
      </Shell>
    ),
  })

  const bookingRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/book/$clinicSlug",
    component: () => {
      const { clinicSlug } = bookingRoute.useParams()
      return (
        <Shell locale={locale} section="booking">
          <BookingPage locale={locale} slug={clinicSlug} />
        </Shell>
      )
    },
  })

  const uiDemoRoutes = includeUiDemo
    ? [
        createRoute({
          getParentRoute: () => rootRoute,
          path: "/dev/ui",
          component: () => <UiDemo locale={locale} />,
        }),
      ]
    : []

  const laneRoutes: readonly AnyRoute[] = LANE_ROUTES.flatMap((build) =>
    build(rootRoute, locale),
  )

  const routeTree = rootRoute.addChildren([
    indexRoute,
    appRoute,
    receptionRoute,
    bookingRoute,
    ...uiDemoRoutes,
    ...laneRoutes,
  ])

  return createRouter({
    routeTree,
    defaultNotFoundComponent: () => <NotFoundPage locale={locale} />,
    ...(history === undefined ? {} : { history }),
  })
}
