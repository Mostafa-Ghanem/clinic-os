/// <reference types="vite/client" />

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
import { UiDemo } from "./routes/ui-demo.tsx"
import { Shell } from "./shell.tsx"

export interface MakeRouterOptions {
  // Defaults to the Vite dev flag so /dev/ui is absent from production builds.
  readonly uiDemo?: boolean | undefined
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

  const uiDemoRoutes = includeUiDemo
    ? [
        createRoute({
          getParentRoute: () => rootRoute,
          path: "/dev/ui",
          component: () => <UiDemo locale={locale} />,
        }),
      ]
    : []

  const routeTree = rootRoute.addChildren([
    indexRoute,
    appRoute,
    receptionRoute,
    bookingRoute,
    ...uiDemoRoutes,
  ])

  return createRouter({
    routeTree,
    ...(history === undefined ? {} : { history }),
  })
}
