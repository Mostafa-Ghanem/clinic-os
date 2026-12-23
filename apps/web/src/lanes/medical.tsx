import { DEFAULT_LOCALE, type Locale } from "@clinic-os/i18n"
import type { Role } from "@clinic-os/shared/permissions"
import { type AnyRoute, createRoute, useParams } from "@tanstack/react-router"
import { ClinicSession } from "../clinic-session.tsx"
import {
  PatientFileLayout,
  type PatientShell,
  patientSectionHref,
} from "../features/patients/file.tsx"
import { AllergyBanner } from "../features/patients/health.tsx"
import { VisitEditor, VisitsPage } from "../features/visits/page.tsx"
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

const SHELLS: readonly PatientShell[] = ["app", "reception"]

// The builder receives only the root route, so the locale follows the same rule as main.tsx.
function documentLocale(): Locale {
  return typeof document !== "undefined" &&
    document.documentElement.lang === "en"
    ? "en"
    : DEFAULT_LOCALE
}

function useRouteParams(): Record<string, string | undefined> {
  return useParams({ strict: false }) as Record<string, string | undefined>
}

function VisitsListPage({ shell }: { readonly shell: PatientShell }) {
  const locale = documentLocale()
  const patientId = useRouteParams().patientId ?? ""
  return (
    <Shell locale={locale} section={shell === "app" ? "doctor" : "reception"}>
      <ClinicSession
        locale={locale}
        renderSelectedClinic={(membership) => (
          <PatientFileLayout
            locale={locale}
            shell={shell}
            clinicId={membership.clinicId}
            patientId={patientId}
            membership={membership}
            activeSection="visits"
          >
            <VisitsPage
              locale={locale}
              clinicId={membership.clinicId}
              patientId={patientId}
              membership={membership}
              renderVisitLink={(visit) => (
                <a
                  className="underline"
                  href={patientSectionHref(
                    shell,
                    patientId,
                    `/visits/${encodeURIComponent(visit.id)}`,
                  )}
                >
                  {visit.providerName}
                </a>
              )}
            />
          </PatientFileLayout>
        )}
      />
    </Shell>
  )
}

function VisitEditorPage({ shell }: { readonly shell: PatientShell }) {
  const locale = documentLocale()
  const params = useRouteParams()
  const patientId = params.patientId ?? ""
  const visitId = params.visitId ?? ""
  return (
    <Shell locale={locale} section={shell === "app" ? "doctor" : "reception"}>
      <ClinicSession
        locale={locale}
        renderSelectedClinic={(membership) => (
          <PatientFileLayout
            locale={locale}
            shell={shell}
            clinicId={membership.clinicId}
            patientId={patientId}
            membership={membership}
            activeSection="visits"
          >
            <AllergyBanner
              clinicId={membership.clinicId}
              patientId={patientId}
              locale={locale}
              membership={membership}
            />
            <VisitEditor
              locale={locale}
              clinicId={membership.clinicId}
              patientId={patientId}
              visitId={visitId}
              membership={membership}
            />
          </PatientFileLayout>
        )}
      />
    </Shell>
  )
}

// Visits list and visit editor under both patient file roots; prescription pages are not registered yet.
export function buildMedicalRoutes(root: AnyRoute): readonly AnyRoute[] {
  return SHELLS.flatMap((shell) => [
    createRoute({
      getParentRoute: () => root,
      path: `/${shell}/patients/$patientId/visits`,
      component: () => <VisitsListPage shell={shell} />,
    }),
    createRoute({
      getParentRoute: () => root,
      path: `/${shell}/patients/$patientId/visits/$visitId`,
      component: () => <VisitEditorPage shell={shell} />,
    }),
  ])
}

// The medical lane has no navigation link until a patient is selected.
export function laneNav(
  _locale: Locale,
  _membership: LaneMembership,
): readonly LaneLink[] {
  return []
}
