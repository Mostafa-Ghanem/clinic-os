import {
  drugListSchema,
  type PrescriptionDto,
  type PrescriptionPut,
  prescriptionDtoSchema,
} from "@clinic-os/shared/prescriptions"
import { ApiError, apiRequest, type ResponseSchema } from "../../lib/client.ts"

export const DRUG_SEARCH_PAGE_SIZE = 10

export type DrugList = ReturnType<typeof drugListSchema.parse>
export type DrugOption = DrugList["data"][number]

function dataEnvelope<T>(schema: ResponseSchema<T>): ResponseSchema<T> {
  return {
    parse(input: unknown): T {
      if (
        typeof input !== "object" ||
        input === null ||
        Object.keys(input).length !== 1 ||
        !("data" in input)
      ) {
        throw new TypeError("Invalid prescription envelope")
      }
      return schema.parse(input.data)
    },
  }
}

const prescriptionEnvelope = dataEnvelope<PrescriptionDto>(
  prescriptionDtoSchema,
)

function prescriptionPath(
  clinicId: string,
  patientId: string,
  visitId: string,
): string {
  return `/v1/clinics/${encodeURIComponent(clinicId)}/patients/${encodeURIComponent(patientId)}/visits/${encodeURIComponent(visitId)}/prescription`
}

export async function getPrescription(
  clinicId: string,
  patientId: string,
  visitId: string,
  signal?: AbortSignal,
): Promise<PrescriptionDto | null> {
  try {
    return await apiRequest(
      prescriptionPath(clinicId, patientId, visitId),
      prescriptionEnvelope,
      { signal },
    )
  } catch (error: unknown) {
    if (error instanceof ApiError && error.status === 404) {
      return null
    }
    throw error
  }
}

export function putPrescription(
  clinicId: string,
  patientId: string,
  visitId: string,
  body: PrescriptionPut,
): Promise<PrescriptionDto> {
  return apiRequest(
    prescriptionPath(clinicId, patientId, visitId),
    prescriptionEnvelope,
    {
      method: "PUT",
      body,
    },
  )
}

// The server also sends form, strength and registration number, which the
// strict shared schema rejects. Only the fields this screen shows are checked.
const drugSearchResponse: ResponseSchema<DrugList> = {
  parse(input: unknown): DrugList {
    const body = input as { readonly data?: readonly Partial<DrugOption>[] }
    return drugListSchema.parse({
      ...body,
      data: body.data?.map(({ id, nameAr, nameEn }) => ({
        id,
        nameAr,
        nameEn,
      })),
    })
  },
}

export function searchDrugs(
  clinicId: string,
  query: { readonly q: string; readonly page?: number },
  signal?: AbortSignal,
): Promise<DrugList> {
  const params = new URLSearchParams({
    q: query.q.trim(),
    page: String(query.page ?? 1),
    pageSize: String(DRUG_SEARCH_PAGE_SIZE),
  })
  return apiRequest(
    `/v1/clinics/${encodeURIComponent(clinicId)}/drugs?${params.toString()}`,
    drugSearchResponse,
    { signal },
  )
}
