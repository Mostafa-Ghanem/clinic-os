import type { Locale, TranslationKey } from "@clinic-os/i18n"
import { direction, featureTranslator, translate } from "@clinic-os/i18n"
import {
  type ClinicProfile,
  clinicProfileSchema,
} from "@clinic-os/shared/administration"
import { type Patient, patientSchema } from "@clinic-os/shared/patients"
import {
  PAPER_SIZES,
  type PrescriptionDto,
  type PrescriptionPrint,
  prescriptionDtoSchema,
} from "@clinic-os/shared/prescriptions"
import { Button, Select } from "@clinic-os/ui/controls"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import type { StaffMembership } from "../../clinic-session.tsx"
import {
  ApiError,
  apiRequest,
  formatCairoDateTime,
  formatCalendarDate,
  type ResponseSchema,
} from "../../lib/client.ts"
import { getPrescription } from "./api.ts"
import rxArMessages from "./ar.json" with { type: "json" }
import rxEnMessages from "./en.json" with { type: "json" }
import arMessages from "./print/ar.json" with { type: "json" }
import enMessages from "./print/en.json" with { type: "json" }

const printT = featureTranslator(arMessages, enMessages)
const rxT = featureTranslator(rxArMessages, rxEnMessages)

export type PaperSize = (typeof PAPER_SIZES)[number]

function dataEnvelope<T>(schema: ResponseSchema<T>): ResponseSchema<T> {
  return {
    parse(input: unknown): T {
      if (
        typeof input !== "object" ||
        input === null ||
        Object.keys(input).length !== 1 ||
        !("data" in input)
      ) {
        throw new TypeError("Invalid response envelope")
      }
      return schema.parse(input.data)
    },
  }
}

const profileEnvelope = dataEnvelope<ClinicProfile>(clinicProfileSchema)
const patientEnvelope = dataEnvelope<Patient>(patientSchema)
const prescriptionEnvelope = dataEnvelope<PrescriptionDto>(
  prescriptionDtoSchema,
)

export function parsePaperQuery(paper: string | undefined): PaperSize | null {
  if (paper === undefined) {
    return "a5"
  }
  if (paper === "a4" || paper === "a5") {
    return paper
  }
  return null
}

export function pageRuleForPaper(paper: PaperSize): string {
  return `@page { size: ${paper === "a4" ? "A4" : "A5"}; }`
}

export function canPrintPrescription(
  membership: StaffMembership | null,
  clinicId: string,
): boolean {
  return (
    membership !== null &&
    membership.clinicId === clinicId &&
    (membership.role === "owner" || membership.role === "doctor")
  )
}

export function prescriptionPrintKey(
  clinicId: string,
  patientId: string,
  visitId: string,
) {
  return ["prescriptions", clinicId, patientId, visitId] as const
}

export function clinicProfileKey(clinicId: string) {
  return ["clinic-profile", clinicId] as const
}

export function printPatientKey(clinicId: string, patientId: string) {
  return ["patients", clinicId, "detail", patientId] as const
}

export function getClinicProfile(
  clinicId: string,
  signal?: AbortSignal,
): Promise<ClinicProfile> {
  return apiRequest(
    `/v1/clinics/${encodeURIComponent(clinicId)}/profile`,
    profileEnvelope,
    { signal },
  )
}

export function getPrintPatient(
  clinicId: string,
  patientId: string,
  signal?: AbortSignal,
): Promise<Patient> {
  return apiRequest(
    `/v1/clinics/${encodeURIComponent(clinicId)}/patients/${encodeURIComponent(patientId)}`,
    patientEnvelope,
    { signal },
  )
}

export function recordPrescriptionPrint(
  clinicId: string,
  patientId: string,
  visitId: string,
  body: PrescriptionPrint,
): Promise<PrescriptionDto> {
  return apiRequest(
    `/v1/clinics/${encodeURIComponent(clinicId)}/patients/${encodeURIComponent(patientId)}/visits/${encodeURIComponent(visitId)}/prescription/print`,
    prescriptionEnvelope,
    {
      method: "POST",
      body,
    },
  )
}

export function resolveStaffPrintUrl(
  origin: string,
  staffPath: string,
  paper: PaperSize,
): string {
  const cleanOrigin = origin.replace(/\/+$/, "")
  const cleanPath = staffPath.startsWith("/") ? staffPath : `/${staffPath}`
  const basePath = cleanPath.split("?")[0] ?? cleanPath
  return `${cleanOrigin}${basePath}?paper=${paper}`
}

export function computeAgeYears(
  birthDate: string | null,
  referenceInstant: string,
): number | null {
  if (birthDate === null) return null
  const parts = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/.exec(birthDate)
  const refDate = new Date(referenceInstant)
  if (parts === null || Number.isNaN(refDate.getTime())) return null
  const birthYear = Number(parts[1])
  const birthMonth = Number(parts[2])
  const birthDay = Number(parts[3])
  const refYear = refDate.getUTCFullYear()
  const refMonth = refDate.getUTCMonth() + 1
  const refDay = refDate.getUTCDate()
  let age = refYear - birthYear
  if (refMonth < birthMonth || (refMonth === birthMonth && refDay < birthDay)) {
    age -= 1
  }
  return age >= 0 ? age : null
}

export async function executePrintIntent(input: {
  readonly clinicId: string
  readonly patientId: string
  readonly visitId: string
  readonly paper: PaperSize
  readonly expectedUpdatedAt: string | null
  readonly onPrint: () => void
}): Promise<
  | { readonly ok: true; readonly prescription: PrescriptionDto }
  | { readonly ok: false; readonly errorKey: TranslationKey }
> {
  try {
    const prescription = await recordPrescriptionPrint(
      input.clinicId,
      input.patientId,
      input.visitId,
      {
        paper: input.paper,
        expectedUpdatedAt: input.expectedUpdatedAt,
      },
    )
    input.onPrint()
    return { ok: true, prescription }
  } catch (error: unknown) {
    return {
      ok: false,
      errorKey:
        error instanceof ApiError ? error.messageKey : "errors.internal",
    }
  }
}

export type PrescriptionPrintViewProps = {
  readonly locale: Locale
  readonly clinicId: string
  readonly patientId: string
  readonly visitId: string
  readonly membership: StaffMembership | null
  readonly paper?: string | undefined
  readonly staffPath?: string | undefined
  readonly origin?: string | undefined
  readonly onPrint?: (() => void) | undefined
  readonly onCopy?: ((url: string) => void | Promise<void>) | undefined
}

export function PrescriptionPrintView({
  locale,
  clinicId,
  patientId,
  visitId,
  membership,
  paper: rawPaper,
  staffPath,
  origin,
  onPrint,
  onCopy,
}: PrescriptionPrintViewProps) {
  const queryClient = useQueryClient()
  const validatedPaper = parsePaperQuery(rawPaper)
  const [selectedPaper, setSelectedPaper] = useState<PaperSize>(
    validatedPaper ?? "a5",
  )
  const [copied, setCopied] = useState(false)

  const allowed =
    validatedPaper !== null && canPrintPrescription(membership, clinicId)

  const rxQuery = useQuery({
    queryKey: prescriptionPrintKey(clinicId, patientId, visitId),
    queryFn: ({ signal }) =>
      getPrescription(clinicId, patientId, visitId, signal),
    enabled: allowed,
  })

  const profileQuery = useQuery({
    queryKey: clinicProfileKey(clinicId),
    queryFn: ({ signal }) => getClinicProfile(clinicId, signal),
    enabled: allowed,
  })

  const patientQuery = useQuery({
    queryKey: printPatientKey(clinicId, patientId),
    queryFn: ({ signal }) => getPrintPatient(clinicId, patientId, signal),
    enabled: allowed,
  })

  const printMutation = useMutation({
    mutationFn: (rx: PrescriptionDto) =>
      recordPrescriptionPrint(clinicId, patientId, visitId, {
        paper: selectedPaper,
        expectedUpdatedAt: rx.updatedAt,
      }),
    onSuccess: (updated) => {
      queryClient.setQueryData(
        prescriptionPrintKey(clinicId, patientId, visitId),
        updated,
      )
      if (onPrint) {
        onPrint()
      } else if (typeof window !== "undefined") {
        window.print()
      }
    },
  })

  if (validatedPaper === null) {
    return (
      <section lang={locale} dir={direction(locale)} className="grid gap-4">
        <p role="alert">{translate(locale, "errors.validation")}</p>
      </section>
    )
  }

  if (membership === null) {
    return (
      <section lang={locale} dir={direction(locale)} className="grid gap-4">
        <p role="status">{printT(locale, "staffOnly")}</p>
      </section>
    )
  }

  if (!allowed) {
    return (
      <section lang={locale} dir={direction(locale)} className="grid gap-4">
        <p role="status">{translate(locale, "errors.forbidden")}</p>
      </section>
    )
  }

  if (rxQuery.isLoading || patientQuery.isLoading) {
    return (
      <section lang={locale} dir={direction(locale)} className="grid gap-4">
        <p role="status">{translate(locale, "services.loading")}</p>
      </section>
    )
  }

  const rx = rxQuery.data
  const profile = profileQuery.data
  const patient = patientQuery.data

  const canExecutePrint =
    rx !== undefined &&
    rx !== null &&
    profile !== undefined &&
    !profileQuery.isError &&
    // A sheet without the patient's name must not leave the clinic.
    patient !== undefined &&
    !patientQuery.isError &&
    !printMutation.isPending

  const provider =
    rx !== undefined && rx !== null && profile !== undefined
      ? profile.providers.find((p) => p.id === rx.providerId)
      : undefined
  const branch =
    rx !== undefined && rx !== null && profile !== undefined
      ? rx.branchId !== null
        ? profile.branches.find((b) => b.id === rx.branchId)
        : profile.branches.length === 1
          ? profile.branches[0]
          : undefined
      : undefined

  const resolvedOrigin =
    origin ?? (typeof window !== "undefined" ? window.location.origin : "")
  const defaultStaffPath =
    staffPath ??
    `/app/clinics/${encodeURIComponent(clinicId)}/patients/${encodeURIComponent(patientId)}/visits/${encodeURIComponent(visitId)}/prescription/print`

  function handleCopy() {
    const url = resolveStaffPrintUrl(
      resolvedOrigin,
      defaultStaffPath,
      selectedPaper,
    )
    if (onCopy) {
      void onCopy(url)
    } else if (typeof navigator !== "undefined" && navigator.clipboard) {
      void navigator.clipboard.writeText(url)
    }
    setCopied(true)
  }

  const age =
    patient !== undefined && rx !== undefined && rx !== null
      ? computeAgeYears(patient.birthDate, rx.visitAt)
      : null

  return (
    <section
      lang={locale}
      dir={direction(locale)}
      className="grid gap-6 bg-white p-6 text-slate-900"
    >
      <style>{pageRuleForPaper(selectedPaper)}</style>

      <div className="flex flex-wrap items-end justify-between gap-3 border-b border-slate-200 pb-4 print:hidden">
        <h1 className="text-lg font-semibold">{printT(locale, "title")}</h1>
        <div className="flex flex-wrap items-end gap-2">
          <Select
            label={printT(locale, "paper")}
            value={selectedPaper}
            onChange={(event) => {
              const next = parsePaperQuery(event.currentTarget.value)
              if (next !== null) {
                setSelectedPaper(next)
                setCopied(false)
              }
            }}
            options={PAPER_SIZES.map((size) => ({
              value: size,
              label: size.toUpperCase(),
            }))}
          />
          <Button variant="secondary" onClick={handleCopy}>
            {copied ? printT(locale, "copied") : printT(locale, "copy")}
          </Button>
          <Button
            disabled={!canExecutePrint}
            onClick={() => {
              if (rx !== undefined && rx !== null) {
                printMutation.mutate(rx)
              }
            }}
          >
            {printT(locale, "print")}
          </Button>
        </div>
      </div>

      {[rxQuery, profileQuery, patientQuery]
        .filter((query) => query.isError)
        .slice(0, 1)
        .map((query) => (
          <p key="load" role="alert" className="text-sm text-red-700">
            {translate(
              locale,
              query.error instanceof ApiError
                ? query.error.messageKey
                : "errors.internal",
            )}
          </p>
        ))}

      {printMutation.isError && (
        <p role="alert" className="text-sm text-red-700">
          {translate(
            locale,
            printMutation.error instanceof ApiError
              ? printMutation.error.messageKey
              : "errors.internal",
          )}
        </p>
      )}

      {profile !== undefined && (
        <header className="grid gap-1 border-b border-slate-300 pb-4">
          <h2 className="text-xl font-bold">{profile.clinic.name}</h2>
          {provider !== undefined && (
            <div className="text-sm">
              <p className="font-semibold">{provider.displayName}</p>
              {provider.specialtyCode !== null && (
                <p className="text-slate-700">{provider.specialtyCode}</p>
              )}
              {provider.licenseNo !== null && (
                <p className="text-slate-700">
                  {printT(locale, "license")}:{" "}
                  <span dir="ltr">{provider.licenseNo}</span>
                </p>
              )}
            </div>
          )}
          {branch !== undefined && (
            <div className="text-xs text-slate-600">
              {branch.address !== null && <p>{branch.address}</p>}
              {branch.phone !== null && (
                <p dir="ltr" className="text-start">
                  {branch.phone}
                </p>
              )}
            </div>
          )}
        </header>
      )}

      {patient !== undefined && rx !== undefined && rx !== null && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
          <div className="flex flex-wrap items-center gap-3">
            <span className="font-semibold">{patient.fullName}</span>
            {age !== null && (
              <span>
                {printT(locale, "age")}: <span dir="ltr">{age}</span>{" "}
                {printT(locale, "years")}
              </span>
            )}
          </div>
          <span className="text-slate-600">
            {formatCairoDateTime(rx.visitAt, locale)}
          </span>
        </div>
      )}

      {rx !== undefined && rx !== null && (
        <div className="grid gap-4">
          <ol className="grid gap-3">
            {[...rx.items]
              .sort((a, b) => a.position - b.position)
              .map((item) => {
                const label =
                  item.drugLabel !== null
                    ? locale === "ar"
                      ? (item.drugLabel.nameAr ?? item.drugLabel.nameEn ?? "")
                      : (item.drugLabel.nameEn ?? item.drugLabel.nameAr ?? "")
                    : (item.freeText ?? "")
                return (
                  <li
                    key={item.id}
                    className="rounded border border-slate-200 p-3 text-sm"
                  >
                    <div className="font-semibold">
                      <span dir="ltr">{item.position}.</span> {label}
                    </div>
                    <div className="mt-1 flex flex-wrap gap-3 text-slate-700">
                      <span dir="auto">{item.dose}</span>
                      <span dir="auto">{item.frequency}</span>
                      <span dir="auto">{item.duration}</span>
                      {item.route !== null && <span>{item.route}</span>}
                    </div>
                  </li>
                )
              })}
          </ol>

          {rx.advice !== null && (
            <p className="text-sm">
              <strong>{rxT(locale, "advice")}:</strong> {rx.advice}
            </p>
          )}
          {rx.nextVisitDate !== null && (
            <p className="text-sm">
              <strong>{rxT(locale, "nextVisitDate")}:</strong>{" "}
              <span>{formatCalendarDate(rx.nextVisitDate, locale)}</span>
            </p>
          )}
        </div>
      )}
    </section>
  )
}
