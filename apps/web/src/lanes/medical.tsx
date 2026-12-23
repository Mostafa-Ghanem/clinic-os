import { DEFAULT_LOCALE, type Locale, translate } from "@clinic-os/i18n"
import type { Role } from "@clinic-os/shared/permissions"
import {
  type AnyRoute,
  createRoute,
  useParams,
  useSearch,
} from "@tanstack/react-router"
import type { ReactNode } from "react"
import { ClinicSession, type StaffMembership } from "../clinic-session.tsx"
import {
  PatientFileLayout,
  type PatientSectionKey,
  type PatientShell,
  patientSectionHref,
} from "../features/patients/file.tsx"
import { AllergyBanner } from "../features/patients/health.tsx"
import { PrescriptionEditor } from "../features/prescriptions/editor.tsx"
import { PrescriptionPrintView } from "../features/prescriptions/print.tsx"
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

function shellSection(shell: PatientShell): "doctor" | "reception" {
  return shell === "app" ? "doctor" : "reception"
}

type PageScope = {
  readonly locale: Locale
  readonly clinicId: string
  readonly patientId: string
  readonly visitId: string
  readonly membership: StaffMembership
}

// Every patient file page except print: session, clinic selection, file layout.
function PatientFilePage({
  shell,
  section,
  banner = false,
  render,
}: {
  readonly shell: PatientShell
  readonly section: PatientSectionKey
  readonly banner?: boolean
  readonly render: (scope: PageScope) => ReactNode
}) {
  const locale = documentLocale()
  const params = useRouteParams()
  const patientId = params.patientId ?? ""
  const visitId = params.visitId ?? ""
  return (
    <Shell locale={locale} section={shellSection(shell)}>
      <ClinicSession
        locale={locale}
        renderSelectedClinic={(membership) => (
          <PatientFileLayout
            locale={locale}
            shell={shell}
            clinicId={membership.clinicId}
            patientId={patientId}
            membership={membership}
            activeSection={section}
          >
            {banner && (
              <AllergyBanner
                clinicId={membership.clinicId}
                patientId={patientId}
                locale={locale}
                membership={membership}
              />
            )}
            {render({
              locale,
              clinicId: membership.clinicId,
              patientId,
              visitId,
              membership,
            })}
          </PatientFileLayout>
        )}
      />
    </Shell>
  )
}

function VisitsListPage({ shell }: { readonly shell: PatientShell }) {
  return (
    <PatientFilePage
      shell={shell}
      section="visits"
      render={({ locale, clinicId, patientId, membership }) => (
        <VisitsPage
          locale={locale}
          clinicId={clinicId}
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
      )}
    />
  )
}

function VisitEditorPage({ shell }: { readonly shell: PatientShell }) {
  return (
    <PatientFilePage
      shell={shell}
      section="visits"
      banner
      render={({ locale, clinicId, patientId, visitId, membership }) => (
        <VisitEditor
          locale={locale}
          clinicId={clinicId}
          patientId={patientId}
          visitId={visitId}
          membership={membership}
        />
      )}
    />
  )
}

function PrescriptionEditorPage({ shell }: { readonly shell: PatientShell }) {
  return (
    <PatientFilePage
      shell={shell}
      section="visits"
      banner
      render={({ locale, clinicId, patientId, visitId, membership }) => (
        <PrescriptionEditor
          locale={locale}
          clinicId={clinicId}
          patientId={patientId}
          visitId={visitId}
          membership={membership}
        />
      )}
    />
  )
}

// Print sits outside the patient file layout. A clinic in the URL must match the session clinic.
function PrescriptionPrintPage({
  shell,
  clinicInPath,
}: {
  readonly shell: PatientShell
  readonly clinicInPath: boolean
}) {
  const locale = documentLocale()
  const params = useRouteParams()
  const patientId = params.patientId ?? ""
  const visitId = params.visitId ?? ""
  const urlClinicId = clinicInPath ? (params.clinicId ?? "") : null
  const search = useSearch({ strict: false }) as Record<string, unknown>
  const paper = typeof search.paper === "string" ? search.paper : undefined
  return (
    <Shell locale={locale} section={shellSection(shell)}>
      <ClinicSession
        locale={locale}
        renderSelectedClinic={(membership) =>
          urlClinicId !== null && urlClinicId !== membership.clinicId ? (
            <p role="status">{translate(locale, "errors.forbidden")}</p>
          ) : (
            <PrescriptionPrintView
              locale={locale}
              clinicId={membership.clinicId}
              patientId={patientId}
              visitId={visitId}
              membership={membership}
              paper={paper}
            />
          )
        }
      />
    </Shell>
  )
}

// Visits list, visit editor, prescription editor and print under both patient file roots.
// The staff print copy link uses the clinic-scoped app path, so that path is registered too.
export function buildMedicalRoutes(root: AnyRoute): readonly AnyRoute[] {
  const shellRoutes = SHELLS.flatMap((shell) => [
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
    createRoute({
      getParentRoute: () => root,
      path: `/${shell}/patients/$patientId/visits/$visitId/prescription`,
      component: () => <PrescriptionEditorPage shell={shell} />,
    }),
    createRoute({
      getParentRoute: () => root,
      path: `/${shell}/patients/$patientId/visits/$visitId/prescription/print`,
      component: () => (
        <PrescriptionPrintPage shell={shell} clinicInPath={false} />
      ),
    }),
  ])
  const clinicPrintRoute = createRoute({
    getParentRoute: () => root,
    path: "/app/clinics/$clinicId/patients/$patientId/visits/$visitId/prescription/print",
    component: () => <PrescriptionPrintPage shell="app" clinicInPath />,
  })
  return [...shellRoutes, clinicPrintRoute]
}

// The medical lane has no navigation link until a patient is selected.
export function laneNav(
  _locale: Locale,
  _membership: LaneMembership,
): readonly LaneLink[] {
  return []
}
