import { type Locale, translate } from "@clinic-os/i18n"
import { type AnyRoute, createRoute, useParams } from "@tanstack/react-router"
import type { ReactNode } from "react"
import { useState } from "react"
import { BookingBrand, BookingPage } from "../features/booking/page.tsx"
import { PrevisitFormPage } from "../features/previsit-form/page.tsx"
import { WaitlistOfferPage } from "../features/waitlist-offer/page.tsx"
import { type Section, Shell } from "../shell.tsx"

// A patient's page changes language where it stands: a reload would lose a
// half-finished booking, and the link token already removed from the address.
function PublicRoute({
  locale,
  section,
  render,
  brand,
}: {
  readonly locale: Locale
  readonly section: Section
  readonly render: (locale: Locale) => ReactNode
  readonly brand?: (locale: Locale) => ReactNode
}) {
  const [active, setActive] = useState(locale)
  return (
    <Shell
      locale={active}
      section={section}
      layout="page"
      onLocale={setActive}
      brand={brand?.(active)}
    >
      {render(active)}
    </Shell>
  )
}

function BookingRoute({ locale }: { readonly locale: Locale }) {
  const { clinicSlug } = useParams({ strict: false })
  return (
    <PublicRoute
      locale={locale}
      section="booking"
      brand={(active) => (
        <BookingBrand
          slug={clinicSlug ?? ""}
          fallback={translate(active, "app.name")}
        />
      )}
      render={(active) => (
        <BookingPage locale={active} slug={clinicSlug ?? ""} />
      )}
    />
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
    createRoute({
      getParentRoute: () => root,
      path: "/previsit",
      component: () => (
        <PublicRoute
          locale={locale}
          section="account"
          render={(active) => <PrevisitFormPage locale={active} />}
        />
      ),
    }),
    createRoute({
      getParentRoute: () => root,
      path: "/waitlist",
      component: () => (
        <PublicRoute
          locale={locale}
          section="account"
          render={(active) => <WaitlistOfferPage locale={active} />}
        />
      ),
    }),
  ]
}
