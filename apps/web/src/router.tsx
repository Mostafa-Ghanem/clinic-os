import type { Locale } from "@clinic-os/i18n"
import {
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  type RouterHistory,
  redirect,
} from "@tanstack/react-router"
import { ClinicSession } from "./clinic-session.tsx"
import { Shell } from "./shell.tsx"

export function makeRouter(locale: Locale, history?: RouterHistory) {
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
        <ClinicSession locale={locale} />
      </Shell>
    ),
  })

  const receptionRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/reception",
    component: () => <Shell locale={locale} section="reception" />,
  })

  const bookingRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/book/$clinicSlug",
    component: () => <Shell locale={locale} section="booking" />,
  })

  const routeTree = rootRoute.addChildren([
    indexRoute,
    appRoute,
    receptionRoute,
    bookingRoute,
  ])

  return createRouter({
    routeTree,
    ...(history === undefined ? {} : { history }),
  })
}
