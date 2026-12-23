import type { Locale } from "@clinic-os/i18n"
import { DEFAULT_LOCALE, featureTranslator } from "@clinic-os/i18n"
import { hasPermission, type Role } from "@clinic-os/shared/permissions"
import { type AnyRoute, createRoute, useParams } from "@tanstack/react-router"
import type { ReactNode } from "react"
import { ClinicSession, type StaffMembership } from "../clinic-session.tsx"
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
import { type Section, Shell } from "../shell.tsx"

export type LaneLink = {
  shell: "app" | "reception"
  href: string
  label: string
}

export type LaneMembership = {
  clinicId: string
  role: Role
}

const patientT = featureTranslator(arMessages, enMessages)
const SECTION_BY_SHELL: Readonly<Record<PatientShell, Section>> = {
  app: "doctor",
  reception: "reception",
}

// The lane builder receives no locale, so this mirrors main.tsx: the document
// language set before the router mounts, Arabic by default.
function currentLocale(): Locale {
  if (
    typeof document !== "undefined" &&
    document.documentElement.lang === "en"
  ) {
    return "en"
  }
  return DEFAULT_LOCALE
}

type PatientParams = { patientId: string; consentId: string }

type ScreenRender = (
  locale: Locale,
  membership: StaffMembership,
  params: PatientParams,
) => ReactNode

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
  const params = useParams({ strict: false })
  const values: PatientParams = {
    patientId: params.patientId ?? "",
    consentId: params.consentId ?? "",
  }
  return (
    <Shell locale={locale} section={SECTION_BY_SHELL[shell]}>
      <ClinicSession
        locale={locale}
        renderSelectedClinic={(membership) =>
          render(locale, membership, values)
        }
      />
    </Shell>
  )
}

function screenRoute(
  root: AnyRoute,
  path: string,
  shell: PatientShell,
  render: ScreenRender,
): AnyRoute {
  return createRoute({
    getParentRoute: () => root,
    path,
    component: () => (
      <PatientScreen locale={currentLocale()} shell={shell} render={render} />
    ),
  })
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

function shellRoutes(root: AnyRoute, shell: PatientShell): AnyRoute[] {
  const base = `/${shell}/patients`
  const file = `${base}/$patientId`
  return [
    screenRoute(root, base, shell, (locale, membership) =>
      canReadPatients(membership, membership.clinicId) ? (
        <PatientList
          locale={locale}
          clinicId={membership.clinicId}
          membership={membership}
          renderPatientName={(patient) => (
            <a href={patientSectionHref(shell, patient.id)}>
              {patient.fullName}
            </a>
          )}
        />
      ) : null,
    ),
    screenRoute(root, file, shell, (locale, membership, params) =>
      fileScreen(
        locale,
        shell,
        membership,
        params.patientId,
        "summary",
        canReadPatients(membership, membership.clinicId) ? (
          <PatientSummary
            locale={locale}
            clinicId={membership.clinicId}
            patientId={params.patientId}
            membership={membership}
          />
        ) : null,
      ),
    ),
    screenRoute(root, `${file}/health`, shell, (locale, membership, params) =>
      fileScreen(
        locale,
        shell,
        membership,
        params.patientId,
        "health",
        canReadHealth(membership, membership.clinicId) ? (
          <PatientHealth
            locale={locale}
            clinicId={membership.clinicId}
            patientId={params.patientId}
            membership={membership}
          />
        ) : null,
      ),
    ),
    screenRoute(root, `${file}/consents`, shell, (locale, membership, params) =>
      fileScreen(
        locale,
        shell,
        membership,
        params.patientId,
        "consents",
        canReadConsents(membership, membership.clinicId) ? (
          <ConsentPage
            locale={locale}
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
      `${file}/consents/$consentId/print`,
      shell,
      (locale, membership, params) =>
        fileScreen(
          locale,
          shell,
          membership,
          params.patientId,
          "consents",
          canReadConsents(membership, membership.clinicId) ? (
            <ConsentPrint
              locale={locale}
              shell={shell}
              clinicId={membership.clinicId}
              patientId={params.patientId}
              consentId={params.consentId}
              membership={membership}
            />
          ) : null,
        ),
    ),
    screenRoute(
      root,
      `${file}/attachments`,
      shell,
      (locale, membership, params) =>
        fileScreen(
          locale,
          shell,
          membership,
          params.patientId,
          "attachments",
          canReadAttachments(membership, membership.clinicId) ? (
            <PatientAttachments
              locale={locale}
              clinicId={membership.clinicId}
              patientId={params.patientId}
              membership={membership}
            />
          ) : null,
        ),
    ),
  ]
}

// Both staff shells mount the same patient screens.
export function buildPatientsRoutes(root: AnyRoute): readonly AnyRoute[] {
  return [...shellRoutes(root, "app"), ...shellRoutes(root, "reception")]
}

// Links appear only where the role may read patients.
export function laneNav(
  locale: Locale,
  membership: LaneMembership,
): readonly LaneLink[] {
  if (!hasPermission(membership.role, "patients:read")) return []
  const label = patientT(locale, "title")
  return [
    { shell: "app", href: "/app/patients", label },
    { shell: "reception", href: "/reception/patients", label },
  ]
}
