import {
  type PrevisitForm,
  type PrevisitLink,
  type PrevisitReview,
  previsitFormSchema,
  previsitLinkSchema,
} from "@clinic-os/shared/previsit"
import { apiRequest, type ResponseSchema } from "../../lib/client.ts"

export type PrevisitQueue = {
  readonly data: readonly PrevisitForm[]
  readonly total: number
}

const clinicPath = (clinicId: string) =>
  `/v1/clinics/${encodeURIComponent(clinicId)}`

function envelope<T>(schema: ResponseSchema<T>): ResponseSchema<T> {
  return {
    parse: (input: unknown) =>
      schema.parse((input as { data?: unknown } | null)?.data),
  }
}

const queueSchema: ResponseSchema<PrevisitQueue> = {
  parse(input: unknown): PrevisitQueue {
    const body = input as { data?: unknown; total?: unknown } | null
    if (!Array.isArray(body?.data) || typeof body.total !== "number") {
      throw new TypeError("Invalid pre-visit queue")
    }
    return {
      data: body.data.map((row) => previsitFormSchema.parse(row)),
      total: body.total,
    }
  },
}

export function previsitQueueKey(clinicId: string) {
  return ["previsit-forms", clinicId] as const
}

export function getPrevisitQueue(
  clinicId: string,
  signal?: AbortSignal,
): Promise<PrevisitQueue> {
  return apiRequest(
    `${clinicPath(clinicId)}/previsit-forms?page=1&pageSize=20`,
    queueSchema,
    { signal },
  )
}

// The token comes back once. It is never cached, stored or logged.
export function issuePrevisitLink(
  clinicId: string,
  appointmentId: string,
): Promise<PrevisitLink> {
  return apiRequest(
    `${clinicPath(clinicId)}/appointments/${encodeURIComponent(appointmentId)}/previsit-form`,
    envelope(previsitLinkSchema),
    { method: "POST" },
  )
}

export function reviewPrevisit(
  clinicId: string,
  formId: string,
  body: PrevisitReview,
): Promise<PrevisitForm> {
  return apiRequest(
    `${clinicPath(clinicId)}/previsit-forms/${encodeURIComponent(formId)}/review`,
    envelope(previsitFormSchema),
    { method: "POST", body },
  )
}
