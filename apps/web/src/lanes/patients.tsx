import type { Locale } from "@clinic-os/i18n"
import { direction, featureTranslator } from "@clinic-os/i18n"
import { hasPermission } from "@clinic-os/shared/permissions"
import { type AnyRoute, createRoute, useParams } from "@tanstack/react-router"
import type { ReactNode } from "react"
import { ClinicSession, type StaffMembership } from "../clinic-session.tsx"
import { canReadAudit, PatientAccessHistory } from "../features/audit/page.tsx"
import { PatientHistory } from "../features/history/history.tsx"
import arMessages from "../features/patients/ar.json" with { type: "json" }
import {
  canReadAttachments,
  PatientAttachments,
} from "../features/patients/attachments.tsx"
import {
  ConsentPage,
  ConsentPrint,
  canReadConsents,
} from "../features/patients/consents.tsx"
import enMessages from "../features/patients/en.json" with { type: "json" }
import {
  PatientFileLayout,
  type PatientSectionKey,
  type PatientShell,
  PatientSummary,
  patientSectionHref,
} from "../features/patients/file.tsx"
import { canReadHealth, PatientHealth } from "../features/patients/health.tsx"
import { canReadPatients, PatientList } from "../features/patients/page.tsx"
import { TodayPrevisit } from "../features/patients/previsit.tsx"
import { documentLocale } from "../locale.ts"
import type { LaneLink, LaneMembership } from "../navigation.ts"
import { type Section, Shell } from "../shell.tsx"

const patientT = featureTranslator(arMessages, enMessages)
const SECTION_BY_SHELL: Readonly<Record<PatientShell, Section>> = {
  app: "doctor",
  reception: "reception",
}

type PatientParams = { patientId: string; consentId: string }

type ScreenRender = (
  locale: Locale,
  membership: StaffMembership,
  params: PatientParams,
) => ReactNode

function useRouteParams(): PatientParams {
  const params = useParams({ strict: false })
  return {
    patientId: params.patientId ?? "",
    consentId: params.consentId ?? "",
  }
}

// Shell and session wrap every patient screen; the render callback decides
// what the selected membership may see.
function PatientScreen({
  locale,
  shell,
  render,
}: {
  locale: Locale
  shell: PatientShell
  render: ScreenRender
}) {
  const values = useRouteParams()
  return (
    <Shell locale={locale} section={SECTION_BY_SHELL[shell]} layout="page">
      <ClinicSession
        locale={locale}
        renderSelectedClinic={(membership) =>
          render(locale, membership, values)
        }
      />
    </Shell>
  )
}

// The print page has no shell header, clinic picker, sign-out or file tabs.
function PrintScreen({
  locale,
  render,
}: {
  locale: Locale
  render: ScreenRender
}) {
  const values = useRouteParams()
  return (
    <div lang={locale} dir={direction(locale)}>
      <ClinicSession
        locale={locale}
        printView
        renderSelectedClinic={(membership) =>
          render(locale, membership, values)
        }
      />
    </div>
  )
}

function screenRoute(
  root: AnyRoute,
  locale: Locale | undefined,
  path: string,
  shell: PatientShell,
  render: ScreenRender,
): AnyRoute {
  return createRoute({
    getParentRoute: () => root,
    path,
    component: () => (
      <PatientScreen
        locale={locale ?? documentLocale()}
        shell={shell}
        render={render}
      />
    ),
  })
}

function printRoute(
  root: AnyRoute,
  locale: Locale | undefined,
  path: string,
  render: ScreenRender,
): AnyRoute {
  return createRoute({
    getParentRoute: () => root,
    path,
    component: () => (
      <PrintScreen locale={locale ?? documentLocale()} render={render} />
    ),
  })
}

// Health drafts are local state. Keying the form by patient drops a draft when
// the user moves to another patient or clinic.
export function healthScopeKey(clinicId: string, patientId: string): string {
  return `${clinicId}:${patientId}`
}

// Wraps a child in the file layout with its section key. The layout only shows
// the tabs the membership may see; the child is omitted when it may not read.
function fileScreen(
  locale: Locale,
  shell: PatientShell,
  membership: StaffMembership,
  patientId: string,
  activeSection: PatientSectionKey,
  child: ReactNode,
): ReactNode {
  return (
    <PatientFileLayout
      locale={locale}
      shell={shell}
      clinicId={membership.clinicId}
      patientId={patientId}
      membership={membership}
      activeSection={activeSection}
    >
      {child}
    </PatientFileLayout>
  )
}

function shellRoutes(
  root: AnyRoute,
  shell: PatientShell,
  locale: Locale | undefined,
): AnyRoute[] {
  const base = `/${shell}/patients`
  const file = `${base}/$patientId`
  return [
    screenRoute(root, locale, base, shell, (screenLocale, membership) =>
      canReadPatients(membership, membership.clinicId) ? (
        <PatientList
          locale={screenLocale}
          clinicId={membership.clinicId}
          membership={membership}
          renderPatientName={(patient) => (
            <a
              className="inline-flex min-h-11 items-center underline"
              href={patientSectionHref(shell, patient.id)}
            >
              {patient.fullName}
            </a>
          )}
        />
      ) : null,
    ),
    screenRoute(root, locale, file, shell, (screenLocale, membership, params) =>
      fileScreen(
        screenLocale,
        shell,
        membership,
        params.patientId,
        "summary",
        canReadPatients(membership, membership.clinicId) ? (
          <div className="space-y-6">
            <TodayPrevisit
              locale={screenLocale}
              clinicId={membership.clinicId}
              patientId={params.patientId}
              membership={membership}
            />
            <PatientHistory
              key={healthScopeKey(membership.clinicId, params.patientId)}
              locale={screenLocale}
              shell={shell}
              clinicId={membership.clinicId}
              patientId={params.patientId}
              membership={membership}
            />
            <PatientSummary
              locale={screenLocale}
              clinicId={membership.clinicId}
              patientId={params.patientId}
              membership={membership}
            />
          </div>
        ) : null,
      ),
    ),
    screenRoute(
      root,
      locale,
      `${file}/health`,
      shell,
      (screenLocale, membership, params) =>
        fileScreen(
          screenLocale,
          shell,
          membership,
          params.patientId,
          "health",
          canReadHealth(membership, membership.clinicId) ? (
            <PatientHealth
              key={healthScopeKey(membership.clinicId, params.patientId)}
              locale={screenLocale}
              clinicId={membership.clinicId}
              patientId={params.patientId}
              membership={membership}
            />
          ) : null,
        ),
    ),
    screenRoute(
      root,
      locale,
      `${file}/consents`,
      shell,
      (screenLocale, membership, params) =>
        fileScreen(
          screenLocale,
          shell,
          membership,
          params.patientId,
          "consents",
          canReadConsents(membership, membership.clinicId) ? (
            <ConsentPage
              locale={screenLocale}
              shell={shell}
              clinicId={membership.clinicId}
              patientId={params.patientId}
              membership={membership}
              now={new Date().toISOString()}
            />
          ) : null,
        ),
    ),
    screenRoute(
      root,
      locale,
      `${file}/access`,
      shell,
      (screenLocale, membership, params) =>
        fileScreen(
          screenLocale,
          shell,
          membership,
          params.patientId,
          "access",
          canReadAudit(membership.role) ? (
            <PatientAccessHistory
              locale={screenLocale}
              membership={membership}
              patientId={params.patientId}
            />
          ) : null,
        ),
    ),
    printRoute(
      root,
      locale,
      `${file}/consents/$consentId/print`,
      (screenLocale, membership, params) =>
        canReadConsents(membership, membership.clinicId) ? (
          <ConsentPrint
            locale={screenLocale}
            shell={shell}
            clinicId={membership.clinicId}
            patientId={params.patientId}
            consentId={params.consentId}
            membership={membership}
          />
        ) : null,
    ),
    screenRoute(
      root,
      locale,
      `${file}/attachments`,
      shell,
      (screenLocale, membership, params) =>
        fileScreen(
          screenLocale,
          shell,
          membership,
          params.patientId,
          "attachments",
          canReadAttachments(membership, membership.clinicId) ? (
            <PatientAttachments
              locale={screenLocale}
              clinicId={membership.clinicId}
              patientId={params.patientId}
              membership={membership}
            />
          ) : null,
        ),
    ),
  ]
}

// Both staff shells mount the same patient screens. The router passes its
// locale; the argument is optional so callers without one still work.
export function buildPatientsRoutes(
  root: AnyRoute,
  locale?: Locale,
): readonly AnyRoute[] {
  return [
    ...shellRoutes(root, "app", locale),
    ...shellRoutes(root, "reception", locale),
  ]
}

// Links appear only where the role may read patients.
export function laneNav(
  locale: Locale,
  membership: LaneMembership,
): readonly LaneLink[] {
  if (!hasPermission(membership.role, "patients:read")) return []
  const link = {
    label: patientT(locale, "title"),
    icon: "patient",
    group: "daily",
    order: 2,
  } as const
  return [
    { ...link, shell: "app", href: "/app/patients" },
    { ...link, shell: "reception", href: "/reception/patients" },
  ]
}
