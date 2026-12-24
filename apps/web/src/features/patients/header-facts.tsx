import type { Locale } from "@clinic-os/i18n"
import { featureTranslator } from "@clinic-os/i18n"
import { cairoDate } from "@clinic-os/shared/free-slots"
import { Tag } from "@clinic-os/ui/tag"
import { useQuery } from "@tanstack/react-query"
import type { StaffMembership } from "../../clinic-session.tsx"
import { LocalDate } from "../../lib/text.tsx"
import { getPrescription } from "../prescriptions/api.ts"
import {
  canAccessPrescription,
  prescriptionKey,
} from "../prescriptions/editor.tsx"
import { listVisits } from "../visits/api.ts"
import fileAr from "./file/ar.json" with { type: "json" }
import fileEn from "./file/en.json" with { type: "json" }
import { canReadHealth, getPatientHealth, healthKey } from "./health.tsx"

const fileT = featureTranslator(fileAr, fileEn)
// How far back the header looks for a prescription.
const RECENT_VISITS = 3

export function ageInYears(birthDate: string, now: string): number {
  const today = cairoDate(now)
  const years = Number(today.slice(0, 4)) - Number(birthDate.slice(0, 4))
  return today.slice(5) < birthDate.slice(5) ? years - 1 : years
}

// The newest of the last few visits that has a prescription. Null is "none
// found", which the header does not turn into "takes no medicine".
export async function lastPrescription(
  clinicId: string,
  patientId: string,
  signal?: AbortSignal,
) {
  const page = await listVisits(
    clinicId,
    patientId,
    { page: 1, pageSize: RECENT_VISITS },
    signal,
  )
  for (const visit of page.data) {
    const found = await getPrescription(clinicId, patientId, visit.id, signal)
    if (found !== null && found.items.length > 0) return found
  }
  return null
}

type FactsProps = {
  readonly locale: Locale
  readonly clinicId: string
  readonly patientId: string
  readonly membership: StaffMembership | null
}

// Chronic conditions and the last prescription. A role that may not read them
// sends no request; the allergy banner beside them says access is restricted.
export function HeaderFacts({
  locale,
  clinicId,
  patientId,
  membership,
}: FactsProps) {
  const readsHealth = canReadHealth(membership, clinicId)
  const readsMedicines = canAccessPrescription(membership, clinicId)
  const health = useQuery({
    queryKey: healthKey(clinicId, patientId),
    queryFn: ({ signal }) => getPatientHealth(clinicId, patientId, signal),
    enabled: readsHealth,
  })
  const medicines = useQuery({
    queryKey: [...prescriptionKey(clinicId, patientId, "last")],
    queryFn: ({ signal }) => lastPrescription(clinicId, patientId, signal),
    enabled: readsMedicines,
  })
  const conditions =
    health.data?.conditions.filter((item) => item.status === "active") ?? []

  return (
    <>
      {readsHealth && conditions.length > 0 ? (
        <p className="flex flex-wrap items-center gap-2">
          <span className="text-sm text-muted">
            {fileT(locale, "conditions")}
          </span>
          {conditions.map((item) => (
            <Tag key={item.id}>{item.text}</Tag>
          ))}
        </p>
      ) : null}
      {readsHealth && health.isError ? (
        <p>
          <Tag tone="waiting">{fileT(locale, "conditionsFailed")}</Tag>
        </p>
      ) : null}
      {readsMedicines && medicines.data ? (
        <p className="flex flex-wrap items-center gap-2">
          <span className="text-sm text-muted">
            {fileT(locale, "lastPrescription")}{" "}
            <LocalDate locale={locale} value={medicines.data.visitAt} />
          </span>
          {medicines.data.items.map((item) => (
            <Tag key={item.id}>
              <bdi>
                {item.freeText ??
                  (locale === "ar"
                    ? (item.drugLabel?.nameAr ?? item.drugLabel?.nameEn)
                    : (item.drugLabel?.nameEn ?? item.drugLabel?.nameAr))}
              </bdi>
            </Tag>
          ))}
        </p>
      ) : null}
      {readsMedicines && medicines.isError ? (
        <p>
          <Tag tone="waiting">{fileT(locale, "medicinesFailed")}</Tag>
        </p>
      ) : null}
    </>
  )
}
