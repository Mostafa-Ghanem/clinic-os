import { z } from "zod"
import { dateSchema, idSchema, instantSchema, pageQuerySchema } from "./base.ts"

export const WAITLIST_MAX_RANGE_DAYS = 90

export const waitlistCreateSchema = z
  .strictObject({
    patientId: idSchema,
    providerId: idSchema,
    branchId: idSchema,
    serviceId: idSchema,
    dateFrom: dateSchema,
    dateTo: dateSchema,
  })
  .refine(
    (value) => {
      const span = Date.parse(value.dateTo) - Date.parse(value.dateFrom)
      return span >= 0 && span <= WAITLIST_MAX_RANGE_DAYS * 86_400_000
    },
    { path: ["dateTo"], message: "Invalid date range" },
  )

export const waitlistEntryStatusSchema = z.enum([
  "waiting",
  "offered",
  "booked",
  "cancelled",
])

export const waitlistOfferStatusSchema = z.enum([
  "pending",
  "accepted",
  "declined",
  "expired",
  "unavailable",
  "withdrawn",
])

export const waitlistQuerySchema = pageQuerySchema.extend({
  status: waitlistEntryStatusSchema.optional(),
})

export const waitlistEntrySchema = z.strictObject({
  id: idSchema,
  patientId: idSchema,
  patientName: z.string(),
  providerId: idSchema,
  branchId: idSchema,
  serviceId: idSchema,
  dateFrom: dateSchema,
  dateTo: dateSchema,
  status: waitlistEntryStatusSchema,
  createdAt: instantSchema,
  // The most recent offer, so staff can see whether it reached the patient.
  offer: z
    .strictObject({
      startsAt: instantSchema,
      expiresAt: instantSchema,
      status: waitlistOfferStatusSchema,
      sendStatus: z.enum(["pending", "sent", "failed"]),
    })
    .nullable(),
})

// "<clinicId>.<offerId>.<HMAC-SHA256 as base64url>"
export const waitlistTokenSchema = z
  .string()
  .regex(
    /^(?:[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.){2}[A-Za-z0-9_-]{43}$/,
  )

export const waitlistViewRequestSchema = z.strictObject({
  token: waitlistTokenSchema,
})

export const waitlistRespondSchema = z.strictObject({
  token: waitlistTokenSchema,
  action: z.enum(["accept", "decline"]),
})

export interface WaitlistOfferText {
  readonly clinicName: string
  readonly cairoDate: string
  readonly cairoTime: string
  readonly link: string
}

export function renderWaitlistOffer(input: WaitlistOfferText): string {
  return `${input.clinicName}: متاح موعد يوم ${input.cairoDate} الساعة ${input.cairoTime}. للحجز أو الاعتذار افتح الرابط: ${input.link}`
}

export type WaitlistCreate = z.infer<typeof waitlistCreateSchema>
export type WaitlistQuery = z.infer<typeof waitlistQuerySchema>
export type WaitlistEntry = z.infer<typeof waitlistEntrySchema>
export type WaitlistRespond = z.infer<typeof waitlistRespondSchema>
