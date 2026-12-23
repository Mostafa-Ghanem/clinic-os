import { z } from "zod"
import { dateSchema, idSchema, instantSchema, moneySchema } from "./base.ts"

const ICD10_CODE_PATTERN = /^[A-Z][0-9]{2}(\.[A-Z0-9]{1,4})?$/
const BOOKING_CODE_PATTERN = /^[A-Z0-9]{12}$/

export const MAX_ATTACHMENT_SIZE_BYTES = 20_971_520

const trimmedText = (max: number) => z.string().trim().min(1).max(max)

// Health

export const ALLERGY_SEVERITIES = [
  "mild",
  "moderate",
  "severe",
  "unknown",
] as const
export const allergySeveritySchema = z.enum(ALLERGY_SEVERITIES)

export const ALLERGY_STATUSES = ["unknown", "none_known", "recorded"] as const
export const allergyStatusValueSchema = z.enum(ALLERGY_STATUSES)

export const CONDITION_STATUSES = ["active", "resolved"] as const
export const conditionStatusSchema = z.enum(CONDITION_STATUSES)

const substanceTextSchema = trimmedText(200)
const substanceCodeSchema = trimmedText(64).nullable()
const reactionSchema = trimmedText(300).nullable()

export const allergyCreateSchema = z.strictObject({
  substanceText: substanceTextSchema,
  substanceCode: substanceCodeSchema.default(null),
  reaction: reactionSchema.default(null),
  severity: allergySeveritySchema.default("unknown"),
})

export const allergySchema = z.strictObject({
  id: idSchema,
  substanceText: substanceTextSchema,
  substanceCode: substanceCodeSchema,
  reaction: reactionSchema,
  severity: allergySeveritySchema,
  createdAt: instantSchema,
})

const conditionTextSchema = trimmedText(300)
const icd10CodeSchema = z.string().regex(ICD10_CODE_PATTERN).nullable()

export const conditionCreateSchema = z.strictObject({
  text: conditionTextSchema,
  icd10Code: icd10CodeSchema.default(null),
  onsetDate: dateSchema.nullable().default(null),
  status: conditionStatusSchema.default("active"),
})

export const conditionPatchSchema = z.strictObject({
  status: conditionStatusSchema,
})

export const conditionSchema = z.strictObject({
  id: idSchema,
  text: conditionTextSchema,
  icd10Code: icd10CodeSchema,
  onsetDate: dateSchema.nullable(),
  status: conditionStatusSchema,
  createdAt: instantSchema,
})

export const healthSchema = z
  .strictObject({
    allergyStatus: allergyStatusValueSchema,
    allergies: z.array(allergySchema),
    conditions: z.array(conditionSchema),
  })
  .refine(
    (health) =>
      health.allergyStatus === "recorded"
        ? health.allergies.length > 0
        : health.allergies.length === 0,
    {
      message: "allergyStatus must match whether allergies are recorded",
      path: ["allergyStatus"],
    },
  )

export const allergyStatusSchema = z.strictObject({
  status: z.enum(["none_known", "unknown"]),
})

// Consents

export const CONSENT_ITEM_KEYS = [
  "care",
  "records",
  "contact",
  "attachments",
  "acknowledgment",
] as const

export const consentItemKeySchema = z.enum(CONSENT_ITEM_KEYS)

export const consentItemSchema = z.strictObject({
  key: consentItemKeySchema,
  accepted: z.boolean(),
})

type ConsentItemKeyInternal = z.infer<typeof consentItemKeySchema>
type ConsentItemInternal = z.infer<typeof consentItemSchema>

const consentItemsSchema = z
  .array(consentItemSchema)
  .transform((items, ctx) => {
    const byKey = new Map<ConsentItemKeyInternal, ConsentItemInternal>()
    for (const item of items) {
      if (byKey.has(item.key)) {
        ctx.addIssue({
          code: "custom",
          message: "Duplicate consent item key",
        })
        return z.NEVER
      }
      byKey.set(item.key, item)
    }

    const ordered: ConsentItemInternal[] = []
    for (const key of CONSENT_ITEM_KEYS) {
      const item = byKey.get(key)
      if (item === undefined) {
        ctx.addIssue({
          code: "custom",
          message: "Missing consent item key",
        })
        return z.NEVER
      }
      ordered.push(item)
    }
    return ordered
  })

const guardianNameSchema = trimmedText(160).nullable()

export const consentCreateSchema = z.strictObject({
  version: z.literal(1),
  items: consentItemsSchema,
  guardianName: guardianNameSchema.default(null),
})

export const consentSchema = z.strictObject({
  id: idSchema,
  patientId: idSchema,
  version: z.int().min(1),
  items: consentItemsSchema,
  signedBy: trimmedText(160),
  guardianName: guardianNameSchema,
  signedAt: instantSchema,
  fileId: idSchema.nullable(),
})

// Attachments

export const ATTACHMENT_UPLOAD_KINDS = [
  "image",
  "radiology",
  "lab",
  "other",
] as const
export const attachmentUploadKindSchema = z.enum(ATTACHMENT_UPLOAD_KINDS)

export const ATTACHMENT_KINDS = [
  "image",
  "radiology",
  "lab",
  "consent",
  "other",
] as const
export const attachmentKindSchema = z.enum(ATTACHMENT_KINDS)

export const ATTACHMENT_MIMES = [
  "application/pdf",
  "image/png",
  "image/jpeg",
] as const
export const attachmentMimeSchema = z.enum(ATTACHMENT_MIMES)

export const attachmentSchema = z.strictObject({
  id: idSchema,
  kind: attachmentKindSchema,
  mime: attachmentMimeSchema,
  size: z.int().min(1).max(MAX_ATTACHMENT_SIZE_BYTES),
  createdAt: instantSchema,
})

// Waiting room

export const WAITING_STATUSES = ["arrived", "in_room"] as const
export const waitingStatusSchema = z.enum(WAITING_STATUSES)

export const waitingRowSchema = z.strictObject({
  position: z.int().min(1),
  bookingCode: z.string().regex(BOOKING_CODE_PATTERN),
  status: waitingStatusSchema,
})

export const waitingSnapshotSchema = z.strictObject({
  data: z.array(waitingRowSchema),
})

// Audit & medical access

export const AUDIT_ENTITIES = [
  "clinic",
  "branch",
  "room",
  "provider",
  "membership",
  "staff_invitation",
  "staff_password_reset",
  "service",
  "schedule",
  "schedule_exception",
  "patient",
  "allergy",
  "condition",
  "consent",
  "attachment",
  "appointment",
  "visit",
  "prescription",
  "charge",
  "payment",
  "payment_refund",
  "charge_void",
  "cashbox_session",
  "expense",
  "medical_file_view",
  "previsit_form",
  "waitlist_entry",
] as const
export const auditEntitySchema = z.enum(AUDIT_ENTITIES)

export const AUDIT_ACTIONS = [
  "create",
  "update",
  "delete",
  "status_change",
] as const
export const auditActionSchema = z.enum(AUDIT_ACTIONS)

const nonEmptyTrimmedText = z.string().trim().min(1)

export const AUDIT_ROLES = [
  "owner",
  "doctor",
  "secretary",
  "nurse",
  "accountant",
  "branch_manager",
] as const

export const PAYMENT_METHODS = [
  "cash",
  "card",
  "transfer",
  "wallet",
  "instapay",
] as const

export const auditSummarySchema = z.strictObject({
  fields: z.array(nonEmptyTrimmedText).optional(),
  version: z.int().min(1).optional(),
  itemCount: z.int().min(0).optional(),
  role: z.enum(AUDIT_ROLES).optional(),
  active: z.boolean().optional(),
  fromStatus: nonEmptyTrimmedText.optional(),
  toStatus: nonEmptyTrimmedText.optional(),
  method: z.enum(PAYMENT_METHODS).optional(),
  amountPiastres: moneySchema.optional(),
  discountPiastres: moneySchema.optional(),
  differencePiastres: z.int().optional(),
  kind: nonEmptyTrimmedText.optional(),
  // Money was recorded against a booking that had already moved on.
  needsReview: z.literal(true).optional(),
})

export const auditEventSchema = z.strictObject({
  id: idSchema,
  actorId: idSchema.nullable(),
  entity: auditEntitySchema,
  entityId: idSchema,
  action: auditActionSchema,
  createdAt: instantSchema,
  summary: auditSummarySchema,
})

export const MEDICAL_ACCESS_SOURCES = [
  "consent",
  "health",
  "attachment_list",
  "attachment_download",
  "visits",
  "prescription",
  "previsit_form",
] as const
export const medicalAccessSourceSchema = z.enum(MEDICAL_ACCESS_SOURCES)

export const medicalAccessSchema = z.strictObject({
  id: idSchema,
  actorId: idSchema,
  source: medicalAccessSourceSchema,
  createdAt: instantSchema,
})

// List envelopes

function listEnvelopeSchema<T extends z.ZodType>(itemSchema: T) {
  return z.strictObject({
    data: z.array(itemSchema),
    page: z.int().min(1).max(1_000_000),
    pageSize: z.int().min(1).max(100),
    total: z.int().min(0).max(Number.MAX_SAFE_INTEGER),
  })
}

export const consentListSchema = listEnvelopeSchema(consentSchema)
export const attachmentListSchema = listEnvelopeSchema(attachmentSchema)
export const auditEventListSchema = listEnvelopeSchema(auditEventSchema)
export const medicalAccessListSchema = listEnvelopeSchema(medicalAccessSchema)

// Inferred types

export type AllergySeverity = z.infer<typeof allergySeveritySchema>
export type AllergyStatusValue = z.infer<typeof allergyStatusValueSchema>
export type AllergyCreate = z.infer<typeof allergyCreateSchema>
export type Allergy = z.infer<typeof allergySchema>
export type ConditionStatus = z.infer<typeof conditionStatusSchema>
export type ConditionCreate = z.infer<typeof conditionCreateSchema>
export type ConditionPatch = z.infer<typeof conditionPatchSchema>
export type Condition = z.infer<typeof conditionSchema>
export type Health = z.infer<typeof healthSchema>
export type AllergyStatus = z.infer<typeof allergyStatusSchema>
export type ConsentItemKey = z.infer<typeof consentItemKeySchema>
export type ConsentItem = z.infer<typeof consentItemSchema>
export type ConsentCreate = z.infer<typeof consentCreateSchema>
export type Consent = z.infer<typeof consentSchema>
export type ConsentList = z.infer<typeof consentListSchema>
export type AttachmentUploadKind = z.infer<typeof attachmentUploadKindSchema>
export type AttachmentKind = z.infer<typeof attachmentKindSchema>
export type AttachmentMime = z.infer<typeof attachmentMimeSchema>
export type Attachment = z.infer<typeof attachmentSchema>
export type AttachmentList = z.infer<typeof attachmentListSchema>
export type WaitingStatus = z.infer<typeof waitingStatusSchema>
export type WaitingRow = z.infer<typeof waitingRowSchema>
export type WaitingSnapshot = z.infer<typeof waitingSnapshotSchema>
export type AuditEntity = z.infer<typeof auditEntitySchema>
export type AuditAction = z.infer<typeof auditActionSchema>
export type AuditSummary = z.infer<typeof auditSummarySchema>
export type AuditEvent = z.infer<typeof auditEventSchema>
export type AuditEventList = z.infer<typeof auditEventListSchema>
export type MedicalAccessSource = z.infer<typeof medicalAccessSourceSchema>
export type MedicalAccess = z.infer<typeof medicalAccessSchema>
export type MedicalAccessList = z.infer<typeof medicalAccessListSchema>
