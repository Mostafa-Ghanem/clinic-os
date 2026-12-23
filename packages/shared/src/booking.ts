import { z } from "zod"
import {
  appointmentSlotsQuerySchema,
  appointmentStatusSchema,
} from "./appointments.ts"
import { instantSchema, mobileSchema, moneySchema } from "./base.ts"

const publicClinicNameSchema = z.string().trim().min(1).max(120)
const publicNameSchema = z.string().trim().min(1).max(160)
const publicBioSchema = z.string().max(500).nullable()
const bookingCodeSchema = z.string().regex(/^[A-Z0-9]{12}$/)
const otpCodeSchema = z.string().regex(/^[0-9]{6}$/)
const challengeHandleSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/)
const manageTokenSchema = z.string().regex(/^[A-Za-z0-9_-]{42}[AQgw]$/)

export const publicClinicSlugSchema = z
  .string()
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
  .min(3)
  .max(63)

export const publicClinicSchema = z.strictObject({
  name: publicClinicNameSchema,
  slug: publicClinicSlugSchema,
  logoUrl: z.string().nullable(),
  publicBio: publicBioSchema,
  bookingMode: z.enum(["instant", "approval"]),
  depositPiastres: moneySchema,
  branches: z.array(
    z.strictObject({
      id: appointmentSlotsQuerySchema.shape.branchId,
      name: publicNameSchema,
    }),
  ),
  providers: z.array(
    z.strictObject({
      id: appointmentSlotsQuerySchema.shape.providerId,
      name: publicNameSchema,
    }),
  ),
  services: z.array(
    z.strictObject({
      id: appointmentSlotsQuerySchema.shape.serviceId,
      nameAr: publicNameSchema,
      nameEn: publicNameSchema.nullable(),
      durationMin: z
        .int()
        .min(5)
        .max(240)
        .refine((value) => value % 5 === 0),
      pricePiastres: moneySchema,
      providerIds: z.array(appointmentSlotsQuerySchema.shape.providerId),
    }),
  ),
})

export const publicSlotsQuerySchema = z.strictObject({
  date: appointmentSlotsQuerySchema.shape.date,
  branchId: appointmentSlotsQuerySchema.shape.branchId,
  providerId: appointmentSlotsQuerySchema.shape.providerId,
  serviceId: appointmentSlotsQuerySchema.shape.serviceId,
})

export const publicSlotsResponseSchema = z.strictObject({
  available: z.array(
    z.strictObject({
      startsAt: instantSchema,
      endsAt: instantSchema,
    }),
  ),
})

export const bookingChallengeRequestSchema = z.strictObject({
  phoneE164: mobileSchema,
  botToken: z.string().min(1).max(2048).optional(),
})

export const bookingChallengeResponseSchema = z.strictObject({
  challengeHandle: challengeHandleSchema,
  expiresAt: instantSchema,
})

export const publicBookingRequestSchema = z.strictObject({
  fullName: publicNameSchema,
  phoneE164: mobileSchema,
  challengeHandle: challengeHandleSchema,
  code: otpCodeSchema,
  branchId: appointmentSlotsQuerySchema.shape.branchId,
  providerId: appointmentSlotsQuerySchema.shape.providerId,
  serviceId: appointmentSlotsQuerySchema.shape.serviceId,
  startsAt: instantSchema,
  reminderOptIn: z.boolean(),
})

export const publicBookingReceiptSchema = z.strictObject({
  bookingCode: bookingCodeSchema,
  startsAt: instantSchema,
  endsAt: instantSchema,
  status: appointmentStatusSchema,
  depositStatus: z.enum(["none", "pending", "paid"]),
  manageToken: manageTokenSchema.nullable(),
})

export const publicManageRequestSchema = z.discriminatedUnion("action", [
  z.strictObject({
    token: manageTokenSchema,
    action: z.literal("acknowledge"),
  }),
  z.strictObject({
    token: manageTokenSchema,
    action: z.literal("cancel"),
  }),
  z.strictObject({
    token: manageTokenSchema,
    action: z.literal("stop"),
  }),
  z.strictObject({
    token: manageTokenSchema,
    action: z.literal("reschedule"),
    startsAt: instantSchema,
  }),
])

export const publicManageResponseSchema = publicBookingReceiptSchema

export const bookingPhoneMatchStatusSchema = z.enum([
  "pending",
  "linked",
  "dismissed",
])
export const bookingPhoneMatchActionSchema = z.enum(["link", "dismiss", "undo"])
// Why an action was refused; sent as the detail code of a 409.
export const bookingPhoneMatchRefusalSchema = z.enum([
  "already_resolved",
  "not_resolved",
  "phone_changed",
  "appointment_closed",
  "has_records",
])

export const bookingPhoneMatchItemSchema = z.strictObject({
  id: z.string(),
  appointmentId: z.string(),
  bookingCode: z.string(),
  startsAt: z.string(),
  newPatientId: z.string(),
  newPatientName: z.string().nullable(),
  matchedPatientId: z.string(),
  matchedPatientName: z.string().nullable(),
  // Names repeat within a family, so reception also compares these.
  phoneE164: z.string().nullable(),
  phoneChanged: z.boolean(),
  matchedPatientBirthDate: z.string().nullable(),
  status: bookingPhoneMatchStatusSchema,
  createdAt: z.string(),
})

export const bookingPhoneMatchListResponseSchema = z.strictObject({
  data: z.array(bookingPhoneMatchItemSchema),
})

export const bookingPhoneMatchResolveResponseSchema = z.strictObject({
  data: z.strictObject({
    id: z.string(),
    status: bookingPhoneMatchStatusSchema,
    appointmentId: z.string(),
    patientId: z.string(),
  }),
})

export type BookingPhoneMatchItem = z.infer<typeof bookingPhoneMatchItemSchema>
export type BookingPhoneMatchAction = z.infer<
  typeof bookingPhoneMatchActionSchema
>
export type BookingPhoneMatchRefusal = z.infer<
  typeof bookingPhoneMatchRefusalSchema
>

export type PublicClinic = z.infer<typeof publicClinicSchema>
export type PublicClinicSlug = z.infer<typeof publicClinicSlugSchema>
export type PublicSlotsQuery = z.infer<typeof publicSlotsQuerySchema>
export type PublicSlotsResponse = z.infer<typeof publicSlotsResponseSchema>
export type BookingChallengeRequest = z.infer<
  typeof bookingChallengeRequestSchema
>
export type BookingChallengeResponse = z.infer<
  typeof bookingChallengeResponseSchema
>
export type PublicBookingRequest = z.infer<typeof publicBookingRequestSchema>
export type PublicBookingReceipt = z.infer<typeof publicBookingReceiptSchema>
export type PublicManageRequest = z.infer<typeof publicManageRequestSchema>
export type PublicManageResponse = z.infer<typeof publicManageResponseSchema>
