import {
  type Patient,
  type PatientCreate,
  type PatientDuplicates,
  type PatientDuplicatesRequest,
  type PatientList,
  type PatientPatch,
  patientDuplicatesSchema,
  patientListSchema,
  patientSchema,
} from "@clinic-os/shared/patients"
import { apiRequest, type ResponseSchema } from "../../lib/client.ts"

export const PATIENTS_PAGE_SIZE = 20

export type PatientListQuery = {
  readonly page: number
  // Omitted when blank, so the server lists every patient.
  readonly q?: string | undefined
}

// Single-item responses are { data }. The inner DTO uses the shared schema.
function dataEnvelope<T>(schema: ResponseSchema<T>): ResponseSchema<T> {
  return {
    parse(input: unknown): T {
      if (
        typeof input !== "object" ||
        input === null ||
        Object.keys(input).length !== 1 ||
        !("data" in input)
      ) {
        throw new TypeError("Invalid patient envelope")
      }
      return schema.parse(input.data)
    },
  }
}

const patientEnvelope = dataEnvelope<Patient>(patientSchema)

function patientsPath(clinicId: string): string {
  return `/v1/clinics/${encodeURIComponent(clinicId)}/patients`
}

function patientPath(clinicId: string, patientId: string): string {
  return `${patientsPath(clinicId)}/${encodeURIComponent(patientId)}`
}

export function listPatients(
  clinicId: string,
  query: PatientListQuery,
  signal?: AbortSignal,
): Promise<PatientList> {
  const params = new URLSearchParams({
    page: String(query.page),
    pageSize: String(PATIENTS_PAGE_SIZE),
  })
  if (query.q !== undefined && query.q.trim() !== "") {
    params.set("q", query.q)
  }
  return apiRequest(
    `${patientsPath(clinicId)}?${params.toString()}`,
    patientListSchema,
    { signal },
  )
}

export function getPatient(
  clinicId: string,
  patientId: string,
  signal?: AbortSignal,
): Promise<Patient> {
  return apiRequest(patientPath(clinicId, patientId), patientEnvelope, {
    signal,
  })
}

export function createPatient(
  clinicId: string,
  input: PatientCreate,
): Promise<Patient> {
  return apiRequest(patientsPath(clinicId), patientEnvelope, {
    method: "POST",
    body: input,
  })
}

export function patchPatient(
  clinicId: string,
  patientId: string,
  patch: PatientPatch,
): Promise<Patient> {
  return apiRequest(patientPath(clinicId, patientId), patientEnvelope, {
    method: "PATCH",
    body: patch,
  })
}

export function findPatientDuplicates(
  clinicId: string,
  request: PatientDuplicatesRequest,
  signal?: AbortSignal,
): Promise<PatientDuplicates> {
  return apiRequest(
    `${patientsPath(clinicId)}/duplicates`,
    patientDuplicatesSchema,
    { method: "POST", body: request, signal },
  )
}
