import type { Locale, TranslationKey } from "@clinic-os/i18n"
import { direction, featureTranslator, translate } from "@clinic-os/i18n"
import type { Patient } from "@clinic-os/shared/patients"
import { hasPermission, type Permission } from "@clinic-os/shared/permissions"
import { Button } from "@clinic-os/ui/controls"
import { Dialog } from "@clinic-os/ui/overlays"
import {
  type QueryClient,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query"
import type { ReactNode } from "react"
import { useState } from "react"
import type { StaffMembership } from "../../clinic-session.tsx"
import { ApiError, formatCalendarDate } from "../../lib/client.ts"
import { Code } from "../../lib/text.tsx"
import { getPatient, patchPatient } from "./api.ts"
import patientAr from "./ar.json" with { type: "json" }
import patientEn from "./en.json" with { type: "json" }
import fileAr from "./file/ar.json" with { type: "json" }
import fileEn from "./file/en.json" with { type: "json" }
import { FailureNotice, PatientForm, type PatientSave } from "./form.tsx"
import { canReadPatients, invalidatePatientLists } from "./page.tsx"

const fileT = featureTranslator(fileAr, fileEn)
const patientT = featureTranslator(patientAr, patientEn)
type FileKey = keyof typeof fileAr

export type PatientShell = "app" | "reception"

export type PatientSectionKey =
  | "summary"
  | "health"
  | "visits"
  | "consents"
  | "attachments"
  | "billing"
  | "access"

export type PatientSection = {
  readonly key: PatientSectionKey
  readonly suffix: string
  readonly permission: Permission
  readonly labelKey: FileKey
}

export const patientSections: readonly PatientSection[] = [
  {
    key: "summary",
    suffix: "",
    permission: "patients:read",
    labelKey: "summary",
  },
  {
    key: "health",
    suffix: "/health",
    permission: "medical:read",
    labelKey: "health",
  },
  {
    key: "visits",
    suffix: "/visits",
    permission: "medical:read",
    labelKey: "visits",
  },
  {
    key: "consents",
    suffix: "/consents",
    permission: "medical:read",
    labelKey: "consents",
  },
  {
    key: "attachments",
    suffix: "/attachments",
    permission: "medical:read",
    labelKey: "attachments",
  },
  {
    key: "billing",
    suffix: "/billing",
    permission: "billing:read",
    labelKey: "billing",
  },
  {
    key: "access",
    suffix: "/access",
    permission: "audit:read",
    labelKey: "access",
  },
] as const

export type PatientFileLayoutProps = {
  readonly locale: Locale
  readonly shell: PatientShell
  readonly clinicId: string
  readonly patientId: string
  readonly membership: StaffMembership | null
  readonly activeSection: PatientSectionKey
  readonly children: ReactNode
}

export type PatientSummaryProps = {
  readonly locale: Locale
  readonly clinicId: string
  readonly patientId: string
  readonly membership: StaffMembership | null
}

export function patientDetailKey(clinicId: string, patientId: string) {
  return ["patients", clinicId, "detail", patientId] as const
}

export function patientSectionHref(
  shell: PatientShell,
  patientId: string,
  suffix = "",
): string {
  return `/${shell}/patients/${encodeURIComponent(patientId)}${suffix}`
}

export function canEditPatients(
  membership: StaffMembership | null,
  clinicId: string,
): boolean {
  return (
    canReadPatients(membership, clinicId) &&
    membership !== null &&
    hasPermission(membership.role, "patients:write")
  )
}

export function visiblePatientSections(
  membership: StaffMembership | null,
  clinicId: string,
): readonly PatientSection[] {
  if (!canReadPatients(membership, clinicId) || membership === null) {
    return []
  }
  return patientSections.filter((section) =>
    hasPermission(membership.role, section.permission),
  )
}

export async function invalidatePatientFile(
  client: QueryClient,
  clinicId: string,
  patientId: string,
): Promise<void> {
  await Promise.all([
    client.invalidateQueries({
      queryKey: patientDetailKey(clinicId, patientId),
    }),
    invalidatePatientLists(client, clinicId),
  ])
}

function errorKey(error: unknown): TranslationKey {
  return error instanceof ApiError ? error.messageKey : "errors.internal"
}

function usePatientDetailQuery(
  clinicId: string,
  patientId: string,
  enabled: boolean,
) {
  return useQuery({
    queryKey: patientDetailKey(clinicId, patientId),
    queryFn: ({ signal }) => getPatient(clinicId, patientId, signal),
    enabled,
  })
}

export function PatientFileLayout({
  locale,
  shell,
  clinicId,
  patientId,
  membership,
  activeSection,
  children,
}: PatientFileLayoutProps) {
  const queryClient = useQueryClient()
  const canRead = canReadPatients(membership, clinicId)
  const canEdit = canEditPatients(membership, clinicId)
  const [dialogOpen, setDialogOpen] = useState(false)
  const [trackedTarget, setTrackedTarget] = useState(`${clinicId}:${patientId}`)
  const targetKey = `${clinicId}:${patientId}`
  if (trackedTarget !== targetKey) {
    setTrackedTarget(targetKey)
    setDialogOpen(false)
  }

  const t = (key: FileKey) => fileT(locale, key)
  const p = (key: keyof typeof patientAr) => patientT(locale, key)
  const base = (key: TranslationKey) => translate(locale, key)

  const detailQuery = usePatientDetailQuery(clinicId, patientId, canRead)

  const edit = useMutation({
    mutationFn: (save: PatientSave) => {
      if (save.mode !== "edit") {
        return Promise.reject(new Error("Only edit is supported here"))
      }
      return patchPatient(clinicId, patientId, save.input)
    },
    onSuccess: () => {
      setDialogOpen(false)
      return invalidatePatientFile(queryClient, clinicId, patientId)
    },
  })

  if (!canRead) {
    return (
      <div dir={direction(locale)} lang={locale} className="p-6 text-start">
        <p role="alert">{base("errors.forbidden")}</p>
      </div>
    )
  }

  if (detailQuery.isPending) {
    return (
      <div dir={direction(locale)} lang={locale} className="p-6 text-start">
        <p role="status">{base("services.loading")}</p>
      </div>
    )
  }

  if (detailQuery.isError) {
    return (
      <div dir={direction(locale)} lang={locale} className="p-6 text-start">
        <FailureNotice
          locale={locale}
          messageKey={errorKey(detailQuery.error)}
          onRetry={() => void detailQuery.refetch()}
        />
      </div>
    )
  }

  const patient = detailQuery.data
  const sections = visiblePatientSections(membership, clinicId)

  return (
    <div
      className="mx-auto max-w-4xl space-y-6 p-6 text-start"
      lang={locale}
      dir={direction(locale)}
    >
      <header className="space-y-4 border-b border-slate-200 pb-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <p className="text-sm font-medium text-slate-600">{t("file")}</p>
            <h1 className="text-2xl font-semibold text-slate-900">
              {patient.fullName}
            </h1>
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-slate-700">
              <span>{p(patient.sex)}</span>
              {patient.birthDate === null ? null : (
                <span>{formatCalendarDate(patient.birthDate, locale)}</span>
              )}
              {patient.phoneE164 === null ? null : (
                <Code>{patient.phoneE164}</Code>
              )}
              <span dir="ltr">{patient.id}</span>
            </div>
          </div>
          {canEdit ? (
            <Dialog
              open={dialogOpen}
              onOpenChange={setDialogOpen}
              title={base("services.edit")}
              description={patient.fullName}
              closeLabel={base("ui.close")}
              trigger={
                <Button variant="secondary">{base("services.edit")}</Button>
              }
            >
              <PatientForm
                locale={locale}
                clinicId={clinicId}
                current={patient}
                pending={edit.isPending}
                onSave={(save) => edit.mutateAsync(save)}
                onCancel={() => setDialogOpen(false)}
              />
            </Dialog>
          ) : null}
        </div>

        <nav aria-label={t("file")}>
          <ul className="flex flex-wrap gap-2">
            {sections.map((section) => {
              const current = activeSection === section.key
              return (
                <li key={section.key}>
                  <a
                    href={patientSectionHref(shell, patientId, section.suffix)}
                    aria-current={current ? "page" : undefined}
                    className={
                      current
                        ? "inline-flex min-h-11 items-center rounded-md bg-sky-700 ps-3 pe-3 py-2 text-sm font-medium text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-700"
                        : "inline-flex min-h-11 items-center rounded-md border border-slate-300 bg-white ps-3 pe-3 py-2 text-sm font-medium text-slate-900 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-700"
                    }
                  >
                    {t(section.labelKey)}
                  </a>
                </li>
              )
            })}
          </ul>
        </nav>
      </header>

      <div>{children}</div>
    </div>
  )
}

type DemographicRow = {
  readonly key: string
  readonly label: string
  readonly value: ReactNode
}

function demographicRows(patient: Patient, locale: Locale): DemographicRow[] {
  const p = (key: keyof typeof patientAr) => patientT(locale, key)
  const rows: DemographicRow[] = [
    {
      key: "patientId",
      label: fileT(locale, "patientId"),
      value: <span dir="ltr">{patient.id}</span>,
    },
    { key: "fullName", label: p("fullName"), value: patient.fullName },
    { key: "sex", label: p("sex"), value: p(patient.sex) },
  ]
  if (patient.birthDate !== null) {
    rows.push({
      key: "birthDate",
      label: p("birthDate"),
      value: formatCalendarDate(patient.birthDate, locale),
    })
  }
  if (patient.phoneE164 !== null) {
    rows.push({
      key: "phoneE164",
      label: p("phoneE164"),
      value: <Code>{patient.phoneE164}</Code>,
    })
  }
  if (patient.nationalId !== null) {
    rows.push({
      key: "nationalId",
      label: p("nationalId"),
      value: <Code>{patient.nationalId}</Code>,
    })
  }
  if (patient.address !== null) {
    rows.push({
      key: "address",
      label: p("address"),
      value: patient.address,
    })
  }
  if (patient.bloodGroup !== null) {
    rows.push({
      key: "bloodGroup",
      label: p("bloodGroup"),
      value: <span dir="ltr">{patient.bloodGroup}</span>,
    })
  }
  if (patient.emergencyContact !== null) {
    rows.push({
      key: "emergencyContact",
      label: p("emergencyContact"),
      value: (
        <span>
          {patient.emergencyContact.name}{" "}
          <Code>{patient.emergencyContact.phoneE164}</Code>
        </span>
      ),
    })
  }
  return rows
}

export function PatientSummary({
  locale,
  clinicId,
  patientId,
  membership,
}: PatientSummaryProps) {
  const canRead = canReadPatients(membership, clinicId)
  const base = (key: TranslationKey) => translate(locale, key)
  const detailQuery = usePatientDetailQuery(clinicId, patientId, canRead)

  if (!canRead) {
    return (
      <div dir={direction(locale)} lang={locale} className="p-6 text-start">
        <p role="alert">{base("errors.forbidden")}</p>
      </div>
    )
  }

  if (detailQuery.isPending) {
    return <p role="status">{base("services.loading")}</p>
  }

  if (detailQuery.isError) {
    return (
      <FailureNotice
        locale={locale}
        messageKey={errorKey(detailQuery.error)}
        onRetry={() => void detailQuery.refetch()}
      />
    )
  }

  const rows = demographicRows(detailQuery.data, locale)

  return (
    <section
      aria-label={fileT(locale, "summary")}
      className="space-y-4 text-start"
      lang={locale}
      dir={direction(locale)}
    >
      <h2 className="text-lg font-semibold text-slate-900">
        {fileT(locale, "summary")}
      </h2>
      <dl className="grid gap-3 sm:grid-cols-2">
        {rows.map((row) => (
          <div key={row.key} className="rounded-md border border-slate-200 p-3">
            <dt className="text-xs font-medium text-slate-600">{row.label}</dt>
            <dd className="mt-1 text-sm text-slate-900">{row.value}</dd>
          </div>
        ))}
      </dl>
    </section>
  )
}
