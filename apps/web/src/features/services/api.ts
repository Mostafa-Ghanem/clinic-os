import {
  type Service,
  type ServiceCreate,
  type ServiceList,
  type ServicePatch,
  serviceListSchema,
  serviceSchema,
} from "@clinic-os/shared/services"
import { apiRequest, type ResponseSchema } from "../../lib/client.ts"

export const SERVICES_PAGE_SIZE = 20

// Creation defaults provider links on the server, so the M0 client omits
// providerIds. Patches omit providerIds too, which preserves existing links.
export type ServiceCreateInput = Omit<ServiceCreate, "providerIds">

// The web package does not depend on zod, so the single-item envelope
// { data } is checked by hand and the inner DTO uses the shared schema.
const serviceEnvelope: ResponseSchema<Service> = {
  parse(input: unknown): Service {
    if (
      typeof input !== "object" ||
      input === null ||
      Object.keys(input).length !== 1 ||
      !("data" in input)
    ) {
      throw new TypeError("Invalid service envelope")
    }
    return serviceSchema.parse(input.data)
  },
}

function servicesPath(clinicId: string): string {
  return `/v1/clinics/${encodeURIComponent(clinicId)}/services`
}

function servicePath(clinicId: string, id: string): string {
  return `${servicesPath(clinicId)}/${encodeURIComponent(id)}`
}

export function getServices(
  clinicId: string,
  page: number,
  signal?: AbortSignal,
): Promise<ServiceList> {
  const query = new URLSearchParams({
    page: String(page),
    pageSize: String(SERVICES_PAGE_SIZE),
  })
  return apiRequest(
    `${servicesPath(clinicId)}?${query.toString()}`,
    serviceListSchema,
    {
      signal,
    },
  )
}

export function createService(
  clinicId: string,
  input: ServiceCreateInput,
): Promise<Service> {
  return apiRequest(servicesPath(clinicId), serviceEnvelope, {
    method: "POST",
    body: input,
  })
}

export function updateService(
  clinicId: string,
  id: string,
  input: ServicePatch,
): Promise<Service> {
  return apiRequest(servicePath(clinicId, id), serviceEnvelope, {
    method: "PATCH",
    body: input,
  })
}

export function deleteService(
  clinicId: string,
  id: string,
): Promise<undefined> {
  return apiRequest(servicePath(clinicId, id), null, { method: "DELETE" })
}
