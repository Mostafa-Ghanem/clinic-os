import type { Locale } from "@clinic-os/i18n"
import { type AnyRoute, createRoute, useParams } from "@tanstack/react-router"
import { BookingPage } from "../features/booking/page.tsx"
import { Shell } from "../shell.tsx"

function BookingRoute({ locale }: { readonly locale: Locale }) {
  const { clinicSlug } = useParams({ strict: false })
  return (
    <Shell locale={locale} section="booking" layout="page">
      <BookingPage locale={locale} slug={clinicSlug ?? ""} />
    </Shell>
  )
}

// Pages for patients. They never ask for a staff session.
export function buildPublicRoutes(
  root: AnyRoute,
  locale: Locale,
): readonly AnyRoute[] {
  return [
    createRoute({
      getParentRoute: () => root,
      path: "/book/$clinicSlug",
      component: () => <BookingRoute locale={locale} />,
    }),
  ]
}
