import {
  DEFAULT_LOCALE,
  direction,
  featureTranslator,
  type Locale,
  translate,
} from "@clinic-os/i18n"
import type { Role } from "@clinic-os/shared/permissions"
import {
  type AnyRoute,
  createRoute,
  useParams,
  useRouter,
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
import rxAr from "../features/prescriptions/ar.json" with { type: "json" }
import {
  canAccessPrescription,
  PrescriptionEditor,
} from "../features/prescriptions/editor.tsx"
import rxEn from "../features/prescriptions/en.json" with { type: "json" }
import { PrescriptionPrintView } from "../features/prescriptions/print.tsx"
import visitAr from "../features/visits/ar.json" with { type: "json" }
import visitEn from "../features/visits/en.json" with { type: "json" }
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
const rxT = featureTranslator(rxAr, rxEn)
const visitT = featureTranslator(visitAr, visitEn)

function visitHref(
  shell: PatientShell,
  patientId: string,
  visitId: string,
  suffix = "",
): string {
  return patientSectionHref(
    shell,
    patientId,
    `/visits/${encodeURIComponent(visitId)}${suffix}`,
  )
}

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
  const router = useRouter()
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
              {visitT(locale, "open")}
            </a>
          )}
          onVisitCreated={(visit) =>
            router.history.push(visitHref(shell, patientId, visit.id))
          }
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
        <>
          {canAccessPrescription(membership, clinicId) && (
            <a
              className="inline-flex min-h-11 items-center font-medium underline"
              href={visitHref(shell, patientId, visitId, "/prescription")}
            >
              {rxT(locale, "open")}
            </a>
          )}
          <VisitEditor
            locale={locale}
            clinicId={clinicId}
            patientId={patientId}
            visitId={visitId}
            membership={membership}
          />
        </>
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
          printHref={visitHref(
            shell,
            patientId,
            visitId,
            "/prescription/print",
          )}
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
  // No shell, clinic picker or sign-out, so the sheet carries no app chrome.
  return (
    <div lang={locale} dir={direction(locale)}>
      <ClinicSession
        locale={locale}
        printView
        renderSelectedClinic={(membership) =>
          urlClinicId !== null && urlClinicId !== membership.clinicId ? (
            <p role="status">{translate(locale, "errors.forbidden")}</p>
          ) : (
            <>
              <a
                className="inline-flex min-h-11 items-center px-6 underline print:hidden"
                href={visitHref(shell, patientId, visitId, "/prescription")}
              >
                {rxT(locale, "back")}
              </a>
              <PrescriptionPrintView
                locale={locale}
                clinicId={membership.clinicId}
                patientId={patientId}
                visitId={visitId}
                membership={membership}
                paper={paper}
              />
            </>
          )
        }
      />
    </div>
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
