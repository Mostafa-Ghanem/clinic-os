import {
  type AppointmentBookingOptions,
  appointmentBookingOptionsSchema,
} from "@clinic-os/shared/appointments"
import {
  icdCodePageSchema,
  type Visit,
  type VisitCreate,
  type VisitPage,
  type VisitPatch,
  visitPageSchema,
  visitSchema,
} from "@clinic-os/shared/visits"
import { apiRequest, type ResponseSchema } from "../../lib/client.ts"

export const VISITS_PAGE_SIZE = 20
export const ICD_PAGE_SIZE = 10

export type IcdCodePage = ReturnType<typeof icdCodePageSchema.parse>
export type IcdCodeItem = IcdCodePage["data"][number]

function dataEnvelope<T>(schema: ResponseSchema<T>): ResponseSchema<T> {
  return {
    parse(input: unknown): T {
      if (
        typeof input !== "object" ||
        input === null ||
        Object.keys(input).length !== 1 ||
        !("data" in input)
      ) {
        throw new TypeError("Invalid visit envelope")
      }
      return schema.parse(input.data)
    },
  }
}

const visitEnvelope = dataEnvelope<Visit>(visitSchema)

function visitsPath(clinicId: string, patientId: string): string {
  return `/v1/clinics/${encodeURIComponent(clinicId)}/patients/${encodeURIComponent(patientId)}/visits`
}

function visitPath(
  clinicId: string,
  patientId: string,
  visitId: string,
): string {
  return `${visitsPath(clinicId, patientId)}/${encodeURIComponent(visitId)}`
}

export function listVisits(
  clinicId: string,
  patientId: string,
  query: { readonly page: number; readonly pageSize?: number },
  signal?: AbortSignal,
): Promise<VisitPage> {
  const params = new URLSearchParams({
    page: String(query.page),
    pageSize: String(query.pageSize ?? VISITS_PAGE_SIZE),
  })
  return apiRequest(
    `${visitsPath(clinicId, patientId)}?${params.toString()}`,
    visitPageSchema,
    { signal },
  )
}

export function getVisit(
  clinicId: string,
  patientId: string,
  visitId: string,
  signal?: AbortSignal,
): Promise<Visit> {
  return apiRequest(visitPath(clinicId, patientId, visitId), visitEnvelope, {
    signal,
  })
}

export function createVisit(
  clinicId: string,
  patientId: string,
  input: VisitCreate,
): Promise<Visit> {
  return apiRequest(visitsPath(clinicId, patientId), visitEnvelope, {
    method: "POST",
    body: input,
  })
}

export function patchVisit(
  clinicId: string,
  patientId: string,
  visitId: string,
  patch: VisitPatch,
): Promise<Visit> {
  return apiRequest(visitPath(clinicId, patientId, visitId), visitEnvelope, {
    method: "PATCH",
    body: patch,
  })
}

export function searchIcdCodes(
  clinicId: string,
  query: { readonly q: string; readonly page?: number },
  signal?: AbortSignal,
): Promise<IcdCodePage> {
  const params = new URLSearchParams({
    q: query.q.trim(),
    page: String(query.page ?? 1),
    pageSize: String(ICD_PAGE_SIZE),
  })
  return apiRequest(
    `/v1/clinics/${encodeURIComponent(clinicId)}/icd10?${params.toString()}`,
    icdCodePageSchema,
    { signal },
  )
}

export function getVisitProviderOptions(
  clinicId: string,
  signal?: AbortSignal,
): Promise<AppointmentBookingOptions> {
  return apiRequest(
    `/v1/clinics/${encodeURIComponent(clinicId)}/appointment-options`,
    appointmentBookingOptionsSchema,
    { signal },
  )
}
