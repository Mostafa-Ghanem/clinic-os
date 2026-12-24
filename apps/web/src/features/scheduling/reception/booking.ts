import type { TranslationKey } from "@clinic-os/i18n"
import {
  type Appointment,
  type AppointmentSlots,
  appointmentSchema,
  appointmentSlotsSchema,
} from "@clinic-os/shared/appointments"
import { cairoDate } from "@clinic-os/shared/free-slots"
import { type Patient, patientListSchema } from "@clinic-os/shared/patients"
import {
  ApiError,
  apiRequest,
  type ResponseSchema,
} from "../../../lib/client.ts"

// The new booking rules and requests, apart from how the dialog looks.
const PAGE_SIZE = 20

const clinicPath = (clinicId: string) =>
  `/v1/clinics/${encodeURIComponent(clinicId)}`

export type BookingSource = "phone" | "walk_in"
export type PatientSummary = Pick<Patient, "id" | "fullName" | "phoneE164">
export type Slot = AppointmentSlots["data"][number]

// Everything the reception form has chosen. Any scope change clears the slot.
export type Booking = {
  readonly source: BookingSource
  readonly patient: PatientSummary | null
  readonly date: string
  readonly branchId: string | null
  readonly providerId: string | null
  readonly serviceId: string | null
  readonly startsAt: string | null
}

export type AppointmentBookingRequest = {
  readonly patientId: string
  readonly branchId: string
  readonly providerId: string
  readonly serviceId: string
  readonly startsAt: string
  readonly source: BookingSource
}

export function initialBooking(now: string): Booking {
  return {
    source: "phone",
    patient: null,
    date: cairoDate(now),
    branchId: null,
    providerId: null,
    serviceId: null,
    startsAt: null,
  }
}

export function withBookingSource(
  current: Booking,
  source: BookingSource,
): Booking {
  return { ...current, source }
}

export function withBookingPatient(
  current: Booking,
  patient: PatientSummary | null,
): Booking {
  return { ...current, patient }
}

export function withBookingSlot(current: Booking, startsAt: string): Booking {
  return { ...current, startsAt }
}

// Date, branch, provider or service changed: the offered slot is no longer valid.
export function withBookingScope(
  current: Booking,
  change:
    | { readonly date: string }
    | { readonly branchId: string | null }
    | { readonly providerId: string | null }
    | { readonly serviceId: string | null },
): Booking {
  return { ...current, ...change, startsAt: null }
}

// A 409 keeps the patient, source and scope, and drops only the slot.
export function afterSlotConflict(current: Booking): Booking {
  return { ...current, startsAt: null }
}

// After a confirmed booking the next one starts with no patient or slot.
export function afterBooked(current: Booking): Booking {
  return { ...current, patient: null, startsAt: null }
}

// Null unless every field is chosen and the slot is one the server offered.
export function bookingRequest(
  booking: Booking,
  offered: readonly Slot[],
): AppointmentBookingRequest | null {
  const { patient, branchId, providerId, serviceId, startsAt, source } = booking
  if (
    patient === null ||
    branchId === null ||
    providerId === null ||
    serviceId === null ||
    startsAt === null
  ) {
    return null
  }
  if (!offered.some((slot) => slot.startsAt === startsAt)) return null
  return {
    patientId: patient.id,
    branchId,
    providerId,
    serviceId,
    startsAt,
    source,
  }
}

function dataEnvelope<T>(schema: ResponseSchema<T>): ResponseSchema<T> {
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

export function getOfferedSlots(
  clinicId: string,
  scope: {
    readonly date: string
    readonly branchId: string
    readonly providerId: string
    readonly serviceId: string
  },
  signal?: AbortSignal,
): Promise<AppointmentSlots> {
  const params = new URLSearchParams({
    date: scope.date,
    branchId: scope.branchId,
    providerId: scope.providerId,
    serviceId: scope.serviceId,
  })
  return apiRequest(
    `${clinicPath(clinicId)}/appointment-slots?${params.toString()}`,
    appointmentSlotsSchema,
    { signal },
  )
}

export function searchPatients(
  clinicId: string,
  q: string,
  signal?: AbortSignal,
) {
  const params = new URLSearchParams({
    q,
    page: "1",
    pageSize: String(PAGE_SIZE),
  })
  return apiRequest(
    `${clinicPath(clinicId)}/patients?${params.toString()}`,
    patientListSchema,
    { signal },
  )
}

export function createAppointment(
  clinicId: string,
  body: AppointmentBookingRequest,
): Promise<Appointment> {
  return apiRequest(
    `${clinicPath(clinicId)}/appointments`,
    dataEnvelope(appointmentSchema),
    { method: "POST", body },
  )
}

// More matches than the page shows: the user must narrow the search.
export function hasMoreMatches(total: number, shown: number): boolean {
  return total > shown
}

export function receptionErrorKey(error: unknown): TranslationKey {
  return error instanceof ApiError ? error.messageKey : "errors.internal"
}
