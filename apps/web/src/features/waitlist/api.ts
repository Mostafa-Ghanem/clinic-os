import { idSchema } from "@clinic-os/shared/base"
import {
  type WaitlistCreate,
  type WaitlistEntry,
  waitlistEntrySchema,
} from "@clinic-os/shared/waitlist"
import { apiRequest, type ResponseSchema } from "../../lib/client.ts"

export const WAITLIST_PAGE_SIZE = 20

export type WaitlistPage = {
  readonly data: readonly WaitlistEntry[]
  readonly page: number
  readonly pageSize: number
  readonly total: number
}

const path = (clinicId: string) =>
  `/v1/clinics/${encodeURIComponent(clinicId)}/waitlist`

const pageSchema: ResponseSchema<WaitlistPage> = {
  parse(input: unknown): WaitlistPage {
    const body = input as Record<string, unknown>
    if (
      typeof input !== "object" ||
      input === null ||
      !Array.isArray(body.data) ||
      typeof body.total !== "number" ||
      typeof body.page !== "number" ||
      typeof body.pageSize !== "number"
    ) {
      throw new TypeError("Invalid waiting list page")
    }
    return {
      data: body.data.map((row) => waitlistEntrySchema.parse(row)),
      page: body.page,
      pageSize: body.pageSize,
      total: body.total,
    }
  },
}

const createdSchema: ResponseSchema<string> = {
  parse(input: unknown): string {
    const body = input as { data?: { id?: unknown } }
    return idSchema.parse(body.data?.id)
  },
}

export function waitlistKey(clinicId: string) {
  return ["waitlist", clinicId] as const
}

export function getWaitlist(
  clinicId: string,
  page: number,
  signal?: AbortSignal,
): Promise<WaitlistPage> {
  const query = new URLSearchParams({
    page: String(page),
    pageSize: String(WAITLIST_PAGE_SIZE),
  })
  return apiRequest(`${path(clinicId)}?${query.toString()}`, pageSchema, {
    signal,
  })
}

export function addToWaitlist(
  clinicId: string,
  body: WaitlistCreate,
): Promise<string> {
  return apiRequest(path(clinicId), createdSchema, { method: "POST", body })
}

export function removeFromWaitlist(
  clinicId: string,
  entryId: string,
): Promise<undefined> {
  return apiRequest(
    `${path(clinicId)}/${encodeURIComponent(entryId)}/cancel`,
    null,
    { method: "POST" },
  )
}
