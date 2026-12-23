import { z } from "zod"
import { idSchema, instantSchema } from "./base.ts"
import { patientPatchSchema } from "./patients.ts"

// A patient link is "<clinicId>.<43 base64url characters>". The clinic part
// only selects the tenant scope; the whole string is the secret.
export const patientLinkTokenSchema = z
  .string()
  .regex(
    /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.[A-Za-z0-9_-]{43}$/,
  )

const fields = patientPatchSchema.shape

// Phone and national ID are identity fields and are never patient-editable here.
export const previsitDetailsSchema = z.strictObject({
  fullName: fields.fullName,
  sex: fields.sex,
  birthDate: fields.birthDate,
  address: fields.address,
  bloodGroup: fields.bloodGroup,
  emergencyContact: fields.emergencyContact,
})

export const PREVISIT_DETAIL_FIELDS = [
  "fullName",
  "sex",
  "birthDate",
  "address",
  "bloodGroup",
  "emergencyContact",
] as const

const freeText = z.string().trim().min(1).max(2000)

export const previsitMedicalSchema = z.strictObject({
  complaint: freeText,
  allergies: freeText.optional(),
  chronicConditions: freeText.optional(),
  medications: freeText.optional(),
})

export const previsitAnswersSchema = z.strictObject({
  details: previsitDetailsSchema,
  medical: previsitMedicalSchema,
})

export const previsitViewRequestSchema = z.strictObject({
  token: patientLinkTokenSchema,
})

export const previsitSubmitRequestSchema = z.strictObject({
  token: patientLinkTokenSchema,
  answers: previsitAnswersSchema,
})

export const previsitReviewSchema = z.discriminatedUnion("decision", [
  z.strictObject({
    decision: z.literal("accept"),
    // Only the listed answers are copied to the patient file.
    fields: z.array(z.enum(PREVISIT_DETAIL_FIELDS)).max(6),
  }),
  z.strictObject({ decision: z.literal("reject") }),
])

export const previsitStatusSchema = z.enum([
  "issued",
  "submitted",
  "accepted",
  "rejected",
  "revoked",
])

export const previsitLinkSchema = z.strictObject({
  id: idSchema,
  token: patientLinkTokenSchema,
  expiresAt: instantSchema,
})

export const previsitViewSchema = z.strictObject({
  clinicName: z.string(),
  appointmentStartsAt: instantSchema,
  expiresAt: instantSchema,
})

export const previsitFormSchema = z.strictObject({
  id: idSchema,
  appointmentId: idSchema,
  patientId: idSchema,
  status: previsitStatusSchema,
  expiresAt: instantSchema,
  submittedAt: instantSchema.nullable(),
  reviewedAt: instantSchema.nullable(),
  details: previsitDetailsSchema.nullable(),
  // Null unless the reader holds medical:read.
  medical: previsitMedicalSchema.nullable(),
})

export type PrevisitAnswers = z.infer<typeof previsitAnswersSchema>
export type PrevisitReview = z.infer<typeof previsitReviewSchema>
export type PrevisitForm = z.infer<typeof previsitFormSchema>
export type PrevisitLink = z.infer<typeof previsitLinkSchema>
export type PrevisitView = z.infer<typeof previsitViewSchema>
