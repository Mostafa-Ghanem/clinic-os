import { z } from "zod"
import { dateSchema, idSchema, instantSchema, pageQuerySchema } from "./base.ts"
import { roleSchema } from "./permissions.ts"

const appointmentNotesSchema = z.string().trim().min(1).max(500)
const bookingCodePattern = /^[A-Z0-9]{12}$/
const optionNameSchema = z.string().trim().min(1).max(160)
const optionDurationSchema = z
  .int()
  .min(5)
  .max(240)
  .refine((durationMin) => durationMin % 5 === 0)

export const appointmentStatusSchema = z.enum([
  "booked",
  "confirmed",
  "arrived",
  "in_room",
  "done",
  "no_show",
  "cancelled",
])

export const appointmentSourceSchema = z.enum(["phone", "walk_in", "online"])

const planningDateSchema = dateSchema.refine(
  (date) => date >= "2000-01-01" && date <= "2099-12-31",
)

const appointmentInstantSchema = instantSchema.refine((value) =>
  value.endsWith(":00.000Z"),
)

const bookingCodeSchema = z.string().regex(bookingCodePattern)

export type AppointmentStatus = z.infer<typeof appointmentStatusSchema>
export type AppointmentSource = z.infer<typeof appointmentSourceSchema>
export type TransitionDecision = "change" | "noop" | "invalid"

const TRANSITIONS: Readonly<
  Record<AppointmentStatus, readonly AppointmentStatus[]>
> = Object.freeze({
  booked: ["confirmed", "arrived", "no_show", "cancelled"],
  confirmed: ["arrived", "no_show", "cancelled"],
  arrived: ["in_room", "cancelled"],
  in_room: ["done"],
  done: [],
  no_show: [],
  cancelled: [],
})

const BLOCKING_STATUSES: ReadonlySet<AppointmentStatus> = new Set([
  "booked",
  "confirmed",
  "arrived",
  "in_room",
])

const RESCHEDULABLE_STATUSES: ReadonlySet<AppointmentStatus> = new Set([
  "booked",
  "confirmed",
])

export function transitionDecision(
  from: AppointmentStatus,
  to: AppointmentStatus,
): TransitionDecision {
  if (from === to) {
    return "noop"
  }
  return TRANSITIONS[from].includes(to) ? "change" : "invalid"
}

export function isBlocking(status: AppointmentStatus): boolean {
  return BLOCKING_STATUSES.has(status)
}

export function canReschedule(status: AppointmentStatus): boolean {
  return RESCHEDULABLE_STATUSES.has(status)
}

export const appointmentCreateSchema = z.strictObject({
  patientId: idSchema,
  providerId: idSchema,
  branchId: idSchema,
  serviceId: idSchema,
  roomId: idSchema.nullable().default(null),
  startsAt: appointmentInstantSchema,
  source: z.enum(["phone", "walk_in"]),
  notes: appointmentNotesSchema.nullable().default(null),
})

export const appointmentPatchSchema = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("transition"),
    status: appointmentStatusSchema,
  }),
  z.strictObject({
    action: z.literal("reschedule"),
    startsAt: appointmentInstantSchema,
  }),
  z.strictObject({
    action: z.literal("notes"),
    notes: appointmentNotesSchema.nullable(),
  }),
])

export const appointmentSchema = z.strictObject({
  id: idSchema,
  patientId: idSchema,
  patientName: z.string().trim().min(1).max(160),
  providerId: idSchema,
  branchId: idSchema,
  serviceId: idSchema,
  roomId: idSchema.nullable(),
  startsAt: instantSchema,
  endsAt: instantSchema,
  status: appointmentStatusSchema,
  source: appointmentSourceSchema,
  bookingCode: bookingCodeSchema,
  notes: appointmentNotesSchema.nullable(),
  createdAt: instantSchema,
  updatedAt: instantSchema,
})

// Who ended a visit, as the server recorded it. The role is null for a visit
// ended before it was stored.
export const appointmentEndedSchema = z.strictObject({
  data: z
    .strictObject({
      name: z.string().max(160),
      role: roleSchema.nullable(),
      at: instantSchema,
    })
    .nullable(),
})
export type AppointmentEnded = z.infer<typeof appointmentEndedSchema>["data"]

// What one patient's account needs: the visits still to come, and the ids of
// those that will never happen, so a fee on one of them is noticed.
export const patientVisitsSchema = z.strictObject({
  data: z.strictObject({
    coming: z.array(appointmentSchema),
    closedIds: z.array(idSchema),
  }),
})
export type PatientVisits = z.infer<typeof patientVisitsSchema>["data"]

export const appointmentListSchema = z.strictObject({
  data: z.array(appointmentSchema),
  page: z.int().min(1).max(1_000_000),
  pageSize: z.int().min(1).max(100),
  total: z.int().min(0).max(Number.MAX_SAFE_INTEGER),
})

export const appointmentCalendarQuerySchema = pageQuerySchema.extend({
  date: planningDateSchema,
  branchId: idSchema.optional(),
  providerId: idSchema.optional(),
})

export const appointmentSlotsQuerySchema = z.strictObject({
  date: planningDateSchema,
  branchId: idSchema,
  providerId: idSchema,
  serviceId: idSchema,
  roomId: idSchema.optional(),
})

export const appointmentSlotsSchema = z.strictObject({
  data: z.array(
    z.strictObject({
      startsAt: instantSchema,
      endsAt: instantSchema,
    }),
  ),
})

export const appointmentBookingOptionsSchema = z.strictObject({
  data: z.strictObject({
    branches: z.array(
      z.strictObject({
        id: idSchema,
        name: optionNameSchema,
      }),
    ),
    providers: z.array(
      z.strictObject({
        id: idSchema,
        name: optionNameSchema,
        isSelf: z.boolean(),
      }),
    ),
    services: z.array(
      z.strictObject({
        id: idSchema,
        nameAr: optionNameSchema,
        nameEn: optionNameSchema.nullable(),
        durationMin: optionDurationSchema,
      }),
    ),
    rooms: z.array(
      z.strictObject({
        id: idSchema,
        branchId: idSchema,
        name: optionNameSchema,
      }),
    ),
  }),
})

export type AppointmentCreate = z.infer<typeof appointmentCreateSchema>
export type AppointmentPatch = z.infer<typeof appointmentPatchSchema>
export type Appointment = z.infer<typeof appointmentSchema>
export type AppointmentList = z.infer<typeof appointmentListSchema>
export type AppointmentCalendarQuery = z.infer<
  typeof appointmentCalendarQuerySchema
>
export type AppointmentSlotsQuery = z.infer<typeof appointmentSlotsQuerySchema>
export type AppointmentSlots = z.infer<typeof appointmentSlotsSchema>
export type AppointmentBookingOptions = z.infer<
  typeof appointmentBookingOptionsSchema
>
