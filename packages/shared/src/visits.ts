import { z } from "zod"
import { dateSchema, idSchema, instantSchema, pageQuerySchema } from "./base.ts"
import { hasPermission, type Role } from "./permissions.ts"

const ICD10_PATTERN = /^[A-Z][0-9]{2}(\.[A-Z0-9]{1,4})?$/
const TENTHS_PATTERN = /^[0-9]+\.[0-9]$/
const HUNDREDTHS_PATTERN = /^[0-9]+\.[0-9]{2}$/
const INT32_MAX = 2147483647
const MAX_DIAGNOSES = 20

function trimmedText(min: number, max: number) {
  return z.string().trim().min(min).max(max)
}

function boundedDecimal(
  pattern: RegExp,
  min: number,
  max: number,
): z.ZodType<string> {
  return z
    .string()
    .regex(pattern)
    .refine((value) => {
      const numeric = Number(value)
      return numeric >= min && numeric <= max
    })
}

const tempCSchema = boundedDecimal(TENTHS_PATTERN, 20, 50)
const weightKgSchema = boundedDecimal(HUNDREDTHS_PATTERN, 0.1, 700)
const heightCmSchema = boundedDecimal(TENTHS_PATTERN, 10, 300)

const vitalsFieldsSchema = z.strictObject({
  bpSys: z.int().min(30).max(300).nullable(),
  bpDia: z.int().min(15).max(200).nullable(),
  pulse: z.int().min(10).max(300).nullable(),
  tempC: tempCSchema.nullable(),
  spo2: z.int().min(0).max(100).nullable(),
  weightKg: weightKgSchema.nullable(),
  heightCm: heightCmSchema.nullable(),
})

export const vitalsSchema = vitalsFieldsSchema.refine(
  (value) =>
    value.bpSys === null || value.bpDia === null || value.bpSys >= value.bpDia,
  { message: "bpSys must be at least bpDia", path: ["bpSys"] },
)

export type Vitals = z.infer<typeof vitalsSchema>

export const icd10CodeSchema = z.string().regex(ICD10_PATTERN)

const diagnosisItemSchema = z.strictObject({
  icd10Code: icd10CodeSchema.nullable(),
  text: trimmedText(1, 300),
  isPrimary: z.boolean(),
})

function normalizedPair(item: z.infer<typeof diagnosisItemSchema>): string {
  const text = item.text.normalize("NFC").replace(/\s+/gu, " ").toLowerCase()
  return `${item.icd10Code ?? ""}\u0000${text}`
}

export const diagnosesSchema = z
  .array(diagnosisItemSchema)
  .max(MAX_DIAGNOSES)
  .superRefine((items, context) => {
    if (items.filter((item) => item.isPrimary).length > 1) {
      context.addIssue({
        code: "custom",
        message: "at most one diagnosis may be primary",
      })
    }
    if (new Set(items.map(normalizedPair)).size !== items.length) {
      context.addIssue({
        code: "custom",
        message: "diagnoses must not repeat a code and text pair",
      })
    }
  })

export type Diagnosis = z.infer<typeof diagnosisItemSchema>

export const visitCreateSchema = z
  .strictObject({
    providerId: idSchema,
    appointmentId: idSchema.nullish(),
  })
  .transform((value) => ({
    providerId: value.providerId,
    appointmentId: value.appointmentId ?? null,
  }))

export type VisitCreate = z.output<typeof visitCreateSchema>

const nullableNote = trimmedText(1, 2000).nullable().optional()

const visitPatchFieldsSchema = z.strictObject({
  expectedVersion: z.int().min(1).max(INT32_MAX),
  complaint: nullableNote,
  history: nullableNote,
  exam: nullableNote,
  plan: nullableNote,
  nextVisitDate: dateSchema.nullable().optional(),
  vitals: vitalsSchema.nullable().optional(),
  diagnoses: diagnosesSchema.optional(),
})

export const visitPatchSchema = visitPatchFieldsSchema.superRefine(
  (value, context) => {
    const { expectedVersion: _expectedVersion, ...edits } = value
    const hasEdit = Object.values(edits).some((edit) => edit !== undefined)
    if (!hasEdit) {
      context.addIssue({
        code: "custom",
        message: "patch must include at least one edit",
      })
    }
  },
)

export type VisitPatch = z.infer<typeof visitPatchSchema>

const visitCommonSchema = z.strictObject({
  id: idSchema,
  providerId: idSchema,
  providerName: z.string(),
  appointmentId: idSchema.nullable(),
  version: z.int().min(1),
  createdAt: instantSchema,
  updatedAt: instantSchema,
  vitals: vitalsSchema,
})

export const visitFullSchema = visitCommonSchema.extend({
  view: z.literal("full"),
  complaint: z.string().nullable(),
  history: z.string().nullable(),
  exam: z.string().nullable(),
  plan: z.string().nullable(),
  nextVisitDate: dateSchema.nullable(),
  diagnoses: diagnosesSchema,
})

export const visitVitalsSchema = visitCommonSchema.extend({
  view: z.literal("vitals"),
})

export const visitSchema = z.discriminatedUnion("view", [
  visitFullSchema,
  visitVitalsSchema,
])

export type Visit = z.infer<typeof visitSchema>

export const visitPageSchema = z.strictObject({
  data: z.array(visitSchema),
  page: z.int().min(1),
  pageSize: z.int().min(1).max(100),
  total: z.int().min(0),
})

export type VisitPage = z.infer<typeof visitPageSchema>

export const visitPageQuerySchema = pageQuerySchema

export const icdSearchQuerySchema = pageQuerySchema.extend({
  q: trimmedText(1, 80),
})

export const icdCodeSchema = z.strictObject({
  code: icd10CodeSchema,
  labelEn: z.string(),
  labelAr: z.string().nullable(),
})

export const icdCodePageSchema = z.strictObject({
  data: z.array(icdCodeSchema),
  page: z.int().min(1),
  pageSize: z.int().min(1).max(100),
  total: z.int().min(0),
})

export type VisitView = "full" | "vitals"

// Owner and doctor read full visits. Nurses read the vitals projection only.
// Every other role, and every inactive membership, is denied.
export function visitViewFor(input: {
  readonly role: Role
  readonly active: boolean
}): VisitView | null {
  if (!input.active || !hasPermission(input.role, "medical:read")) {
    return null
  }
  if (input.role === "owner" || input.role === "doctor") {
    return "full"
  }
  if (input.role === "nurse") {
    return "vitals"
  }
  return null
}
