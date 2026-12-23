import type { Locale } from "@clinic-os/i18n"
import { DEFAULT_LOCALE, featureTranslator } from "@clinic-os/i18n"
import type { Role } from "@clinic-os/shared/permissions"
import { type AnyRoute, createRoute, useParams } from "@tanstack/react-router"
import type { ReactNode } from "react"
import { ClinicSession, type StaffMembership } from "../clinic-session.tsx"
import { PatientBilling } from "../features/billing/page.tsx"
import quickPayAr from "../features/billing/quick-pay/ar.json" with {
  type: "json",
}
import quickPayEn from "../features/billing/quick-pay/en.json" with {
  type: "json",
}
import { QuickPay, quickPayAccess } from "../features/billing/quick-pay.tsx"
import cashboxAr from "../features/cashbox/ar.json" with { type: "json" }
import cashboxEn from "../features/cashbox/en.json" with { type: "json" }
import { CashboxPage, canReadCashbox } from "../features/cashbox/page.tsx"
import { PatientFileLayout } from "../features/patients/file.tsx"
import { Shell } from "../shell.tsx"

export type LaneLink = {
  shell: "app" | "reception"
  href: string
  label: string
}

export type LaneMembership = {
  clinicId: string
  role: Role
}

const cashboxT = featureTranslator(cashboxAr, cashboxEn)
const quickPayT = featureTranslator(quickPayAr, quickPayEn)

// Route components receive no locale from the router, so they read the
// document language that main.tsx sets before the router mounts.
function currentLocale(): Locale {
  if (typeof document === "undefined") return DEFAULT_LOCALE
  return document.documentElement.lang === "en" ? "en" : DEFAULT_LOCALE
}

// Each page sits in its shell and waits for the session to pick the clinic.
// Clinic-scoped pages take the clinic from the URL and show only when the
// selected membership is that clinic. Patient tabs have no clinic in the URL,
// so they take it from the active membership, as the patients lane does.
function ShellPage({
  section,
  render,
  clinicFromUrl = true,
}: {
  section: "doctor" | "reception"
  render: (membership: StaffMembership, clinicId: string) => ReactNode
  clinicFromUrl?: boolean
}) {
  const locale = currentLocale()
  const { clinicId } = useParams({ strict: false })
  const id = clinicId ?? ""
  return (
    <Shell locale={locale} section={section}>
      <ClinicSession
        locale={locale}
        renderSelectedClinic={(membership) => {
          if (!clinicFromUrl) return render(membership, membership.clinicId)
          return membership.clinicId === id ? render(membership, id) : null
        }}
      />
    </Shell>
  )
}

function CashboxRoute() {
  return (
    <ShellPage
      section="reception"
      render={(membership, clinicId) => (
        <CashboxPage
          locale={currentLocale()}
          membership={membership}
          clinicId={clinicId}
          now={new Date().toISOString()}
        />
      )}
    />
  )
}

function QuickPayRoute() {
  return (
    <ShellPage
      section="reception"
      render={(membership, clinicId) => (
        <QuickPay
          locale={currentLocale()}
          membership={membership}
          clinicId={clinicId}
        />
      )}
    />
  )
}

function PatientBillingTabRoute({ shell }: { shell: "app" | "reception" }) {
  const { patientId } = useParams({ strict: false })
  return (
    <ShellPage
      section={shell === "app" ? "doctor" : "reception"}
      clinicFromUrl={false}
      render={(membership, clinicId) => (
        <PatientFileLayout
          locale={currentLocale()}
          shell={shell}
          clinicId={clinicId}
          patientId={patientId ?? ""}
          membership={membership}
          activeSection="billing"
        >
          <PatientBilling
            locale={currentLocale()}
            membership={membership}
            clinicId={clinicId}
            patientId={patientId ?? ""}
          />
        </PatientFileLayout>
      )}
    />
  )
}

// Billing-only ledger for accountants who cannot read patient demographics.
function BillingOnlyLedgerRoute() {
  const { patientId } = useParams({ strict: false })
  return (
    <ShellPage
      section="reception"
      render={(membership, clinicId) => (
        <PatientBilling
          locale={currentLocale()}
          membership={membership}
          clinicId={clinicId}
          patientId={patientId ?? ""}
        />
      )}
    />
  )
}

export function buildBillingRoutes(root: AnyRoute): readonly AnyRoute[] {
  return [
    createRoute({
      getParentRoute: () => root,
      path: "/app/patients/$patientId/billing",
      component: () => <PatientBillingTabRoute shell="app" />,
    }),
    createRoute({
      getParentRoute: () => root,
      path: "/reception/patients/$patientId/billing",
      component: () => <PatientBillingTabRoute shell="reception" />,
    }),
    createRoute({
      getParentRoute: () => root,
      path: "/reception/clinics/$clinicId/billing/patients/$patientId",
      component: BillingOnlyLedgerRoute,
    }),
    createRoute({
      getParentRoute: () => root,
      path: "/reception/clinics/$clinicId/cashbox",
      component: CashboxRoute,
    }),
    createRoute({
      getParentRoute: () => root,
      path: "/reception/clinics/$clinicId/quick-pay",
      component: QuickPayRoute,
    }),
  ]
}

// Links appear only for memberships that may use the screen.
export function laneNav(
  locale: Locale,
  membership: LaneMembership,
): readonly LaneLink[] {
  const links: LaneLink[] = []
  const role = membership.role
  const clinicId = membership.clinicId
  const base = `/reception/clinics/${encodeURIComponent(clinicId)}`
  if (canReadCashbox(role)) {
    links.push({
      shell: "reception",
      href: `${base}/cashbox`,
      label: cashboxT(locale, "title"),
    })
  }
  if (quickPayAccess({ clinicId, role }, clinicId)) {
    links.push({
      shell: "reception",
      href: `${base}/quick-pay`,
      label: quickPayT(locale, "title"),
    })
  }
  return links
}
