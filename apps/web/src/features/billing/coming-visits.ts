import {
  type PatientVisits,
  patientVisitsSchema,
} from "@clinic-os/shared/appointments"
import { apiRequest } from "../../lib/client.ts"

export const patientVisitsKey = (clinicId: string, patientId: string) =>
  ["appointments", clinicId, "patient", patientId] as const

// One request: the visits still to come, and the ids of those cancelled or missed.
export async function getPatientVisits(
  clinicId: string,
  patientId: string,
  signal?: AbortSignal,
): Promise<PatientVisits> {
  const body = await apiRequest(
    `/v1/clinics/${encodeURIComponent(clinicId)}/patients/${encodeURIComponent(patientId)}/appointments`,
    patientVisitsSchema,
    { signal },
  )
  return body.data
}
