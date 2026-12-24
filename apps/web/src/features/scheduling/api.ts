import {
  type Appointment,
  type AppointmentBookingOptions,
  type AppointmentList,
  type AppointmentPatch,
  appointmentBookingOptionsSchema,
  appointmentCalendarQuerySchema,
  appointmentListSchema,
  appointmentSchema,
} from "@clinic-os/shared/appointments"
import { hasPermission, type Role } from "@clinic-os/shared/permissions"
import { apiRequest, type ResponseSchema } from "../../lib/client.ts"

// Appointment requests shared by the doctor, reception and visit screens.
export const PAGE_SIZE = 20
const DAY_PAGE_SIZE = 100
const MAX_DAY_PAGES = 50

export type DayMembership = { readonly clinicId: string; readonly role: Role }

export type DayQuery = {
  readonly date: string
  readonly branchId: string | null
  readonly providerId: string
  readonly page: number
}

// The user's choices. Null means the default: Cairo today, the active
// provider, all branches. Any provider, date or branch change resets page.
export type DayChoice = {
  readonly date: string | null
  readonly providerId: string | null
  readonly branchId: string | null
  readonly page: number
}

export const INITIAL_DAY_CHOICE: DayChoice = {
  date: null,
  providerId: null,
  branchId: null,
  page: 1,
}

export function canShowPatientLink(role: Role): boolean {
  return hasPermission(role, "patients:read")
}

export function isPlanningDate(value: string): boolean {
  return appointmentCalendarQuerySchema.shape.date.safeParse(value).success
}

export function withDayChoice(
  current: DayChoice,
  change: Partial<Omit<DayChoice, "page">> | { readonly page: number },
): DayChoice {
  if ("page" in change && Object.keys(change).length === 1) {
    return { ...current, page: change.page }
  }
  return { ...current, ...change, page: 1 }
}

function envelopeOf<T>(schema: ResponseSchema<T>): ResponseSchema<T> {
  return {
    parse(input: unknown): T {
      if (
        typeof input !== "object" ||
        input === null ||
        Object.keys(input).length !== 1 ||
        !("data" in input)
      ) {
        throw new TypeError("Invalid appointment envelope")
      }
      return schema.parse(input.data)
    },
  }
}

const clinicPath = (clinicId: string) =>
  `/v1/clinics/${encodeURIComponent(clinicId)}`

export function getAppointmentOptions(
  clinicId: string,
  signal?: AbortSignal,
): Promise<AppointmentBookingOptions> {
  return apiRequest(
    `${clinicPath(clinicId)}/appointment-options`,
    appointmentBookingOptionsSchema,
    { signal },
  )
}

export function getDayAppointments(
  clinicId: string,
  query: DayQuery,
  signal?: AbortSignal,
): Promise<AppointmentList> {
  const params = new URLSearchParams({
    date: query.date,
    providerId: query.providerId,
    page: String(query.page),
    pageSize: String(PAGE_SIZE),
  })
  if (query.branchId !== null) params.set("branchId", query.branchId)
  return apiRequest(
    `${clinicPath(clinicId)}/appointments?${params.toString()}`,
    appointmentListSchema,
    { signal },
  )
}

export function getAppointment(
  clinicId: string,
  appointmentId: string,
  signal?: AbortSignal,
): Promise<Appointment> {
  return apiRequest(
    `${clinicPath(clinicId)}/appointments/${encodeURIComponent(appointmentId)}`,
    envelopeOf(appointmentSchema),
    { signal },
  )
}

export function patchAppointment(
  clinicId: string,
  appointmentId: string,
  patch: AppointmentPatch,
): Promise<Appointment> {
  return apiRequest(
    `${clinicPath(clinicId)}/appointments/${encodeURIComponent(appointmentId)}`,
    envelopeOf(appointmentSchema),
    { method: "PATCH", body: patch },
  )
}

function getDayPage(
  clinicId: string,
  branchId: string | null,
  date: string,
  page: number,
  signal?: AbortSignal,
) {
  const params = new URLSearchParams({
    date,
    page: String(page),
    pageSize: String(DAY_PAGE_SIZE),
  })
  if (branchId !== null) params.set("branchId", branchId)
  return apiRequest(
    `${clinicPath(clinicId)}/appointments?${params.toString()}`,
    appointmentListSchema,
    { signal },
  )
}

export async function getBranchDay(
  clinicId: string,
  branchId: string | null,
  date: string,
  signal?: AbortSignal,
): Promise<Appointment[]> {
  const rows: Appointment[] = []
  for (let page = 1; page <= MAX_DAY_PAGES; page += 1) {
    const list = await getDayPage(clinicId, branchId, date, page, signal)
    rows.push(...list.data)
    if (list.data.length === 0 || page * list.pageSize >= list.total) break
  }
  return rows
}

// Every appointment of the clinic's day, across branches and providers.
export function getClinicDay(
  clinicId: string,
  date: string,
  signal?: AbortSignal,
): Promise<Appointment[]> {
  return getBranchDay(clinicId, null, date, signal)
}
