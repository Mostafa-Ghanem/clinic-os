/// <reference types="vite/client" />

import type { Locale } from "@clinic-os/i18n"
import {
  type AnyRoute,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  type RouterHistory,
  redirect,
  useRouterState,
} from "@tanstack/react-router"
import { useMemo } from "react"
import { ClinicSession } from "./clinic-session.tsx"
import { BookingPage } from "./features/booking/page.tsx"
import { NotFoundPage } from "./features/not-found/page.tsx"
import { SectionsPage } from "./hub.tsx"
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
import { type LaneMembership, NavigationContext } from "./navigation.ts"
import { UiDemo } from "./routes/ui-demo.tsx"
import { Shell } from "./shell.tsx"

export interface MakeRouterOptions {
  // Defaults to the Vite dev flag so /dev/ui is absent from production builds.
  readonly uiDemo?: boolean | undefined
}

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

// Hands the frame its links and the address, which it cannot import itself.
function Root({ locale }: { readonly locale: Locale }) {
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  })
  const navigation = useMemo(
    () => ({
      pathname,
      linksFor: (membership: LaneMembership) =>
        LANE_NAV.flatMap((nav) => nav(locale, membership)),
    }),
    [locale, pathname],
  )
  return (
    <NavigationContext value={navigation}>
      <Outlet />
    </NavigationContext>
  )
}

export function makeRouter(
  locale: Locale,
  history?: RouterHistory,
  options: MakeRouterOptions = {},
) {
  const includeUiDemo = options.uiDemo ?? import.meta.env.DEV
  const rootRoute = createRootRoute({
    component: () => <Root locale={locale} />,
    notFoundComponent: () => <NotFoundPage locale={locale} />,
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
      <Shell locale={locale} section="doctor" layout="page">
        <ClinicSession
          locale={locale}
          renderSelectedClinic={(membership) => (
            <SectionsPage locale={locale} membership={membership} />
          )}
        />
      </Shell>
    ),
  })

  const receptionRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/reception",
    component: () => (
      <Shell locale={locale} section="reception" layout="page">
        <ClinicSession
          locale={locale}
          renderSelectedClinic={(membership) => (
            <SectionsPage locale={locale} membership={membership} />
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
