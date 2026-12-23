import { z } from "zod"
import {
  dateSchema,
  idSchema,
  instantSchema,
  mobileSchema,
  pageQuerySchema,
} from "./base.ts"

const TATWEEL = "\u0640"
const ARABIC_MARK_PATTERN = /\p{Mark}/u
const ARABIC_SCRIPT_PATTERN = /\p{Script_Extensions=Arabic}/u
const CONTROL_OR_BIDI_PATTERN = /[\p{Cc}\u202A-\u202E\u2066-\u2069]/u
const NATIONAL_ID_PATTERN = /^[0-9]{14}$/

const LOOKUP_LETTERS: Readonly<Record<string, string>> = Object.freeze({
  "\u0623": "\u0627",
  "\u0625": "\u0627",
  "\u0622": "\u0627",
  "\u0671": "\u0627",
  "\u0624": "\u0648",
  "\u0626": "\u064A",
  "\u0621": "",
  "\u0629": "\u0647",
  "\u0649": "\u064A",
})

function isArabicMark(char: string): boolean {
  return ARABIC_MARK_PATTERN.test(char) && ARABIC_SCRIPT_PATTERN.test(char)
}

function foldDigit(char: string): string | null {
  const code = char.codePointAt(0) ?? 0
  if (code >= 0x0660 && code <= 0x0669) {
    return String(code - 0x0660)
  }
  if (code >= 0x06f0 && code <= 0x06f9) {
    return String(code - 0x06f0)
  }
  return null
}

export function normalizePatientName(value: string): string {
  let folded = ""
  for (const char of value.normalize("NFC")) {
    if (char === TATWEEL || isArabicMark(char)) {
      continue
    }
    folded += foldDigit(char) ?? LOOKUP_LETTERS[char] ?? char
  }
  return folded.toLowerCase().replace(/\s+/gu, " ").trim()
}

function displayNameSchema(max: number) {
  return z
    .string()
    .refine((value) => !CONTROL_OR_BIDI_PATTERN.test(value.normalize("NFC")), {
      message: "Name contains control or bidi override characters",
    })
    .transform((value) => value.normalize("NFC").trim())
    .pipe(
      z
        .string()
        .min(1)
        .max(max)
        .refine((value) => normalizePatientName(value).length > 0, {
          message: "Name has no lookup characters",
        }),
    )
}

const fullNameSchema = displayNameSchema(160)
const addressSchema = z.string().trim().min(1).max(300)
const nationalIdSchema = z.string().regex(NATIONAL_ID_PATTERN)

export const patientSexSchema = z.enum(["female", "male", "unknown"])

export const bloodGroupSchema = z.enum([
  "A+",
  "A-",
  "B+",
  "B-",
  "AB+",
  "AB-",
  "O+",
  "O-",
])

export const emergencyContactSchema = z.strictObject({
  name: displayNameSchema(160),
  phoneE164: mobileSchema,
})

export const patientCreateSchema = z.strictObject({
  fullName: fullNameSchema,
  sex: patientSexSchema,
  birthDate: dateSchema.nullable().default(null),
  phoneE164: mobileSchema.nullable().default(null),
  nationalId: nationalIdSchema.nullable().default(null),
  address: addressSchema.nullable().default(null),
  bloodGroup: bloodGroupSchema.nullable().default(null),
  emergencyContact: emergencyContactSchema.nullable().default(null),
})

export const patientPatchSchema = z
  .strictObject({
    fullName: fullNameSchema.optional(),
    sex: patientSexSchema.optional(),
    birthDate: dateSchema.nullable().optional(),
    phoneE164: mobileSchema.nullable().optional(),
    nationalId: nationalIdSchema.nullable().optional(),
    address: addressSchema.nullable().optional(),
    bloodGroup: bloodGroupSchema.nullable().optional(),
    emergencyContact: emergencyContactSchema.nullable().optional(),
  })
  .refine(
    (patch) => Object.values(patch).some((value) => value !== undefined),
    { message: "At least one patient field is required" },
  )

export const patientSchema = z.strictObject({
  id: idSchema,
  fullName: fullNameSchema,
  sex: patientSexSchema,
  birthDate: dateSchema.nullable(),
  phoneE164: mobileSchema.nullable(),
  nationalId: nationalIdSchema.nullable(),
  address: addressSchema.nullable(),
  bloodGroup: bloodGroupSchema.nullable(),
  emergencyContact: emergencyContactSchema.nullable(),
  createdAt: instantSchema,
  updatedAt: instantSchema,
})

export const patientListSchema = z.strictObject({
  data: z.array(patientSchema),
  page: z.int().min(1).max(1_000_000),
  pageSize: z.int().min(1).max(100),
  total: z.int().min(0).max(Number.MAX_SAFE_INTEGER),
})

export const patientQuerySchema = pageQuerySchema.extend({
  q: z.string().trim().min(1).max(160).optional(),
})

export const patientDuplicateMatchSchema = z.enum([
  "nationalId",
  "phoneE164",
  "fullNameAndBirthDate",
])

const DUPLICATE_MATCH_ORDER = [
  "nationalId",
  "phoneE164",
  "fullNameAndBirthDate",
] as const

// Reasons come in contract order, each at most once, so one row per patient is stable.
export const patientDuplicateMatchesSchema = z
  .array(patientDuplicateMatchSchema)
  .min(1)
  .max(DUPLICATE_MATCH_ORDER.length)
  .refine(
    (reasons) =>
      reasons.every(
        (reason, index) =>
          index === 0 ||
          DUPLICATE_MATCH_ORDER.indexOf(reason) >
            DUPLICATE_MATCH_ORDER.indexOf(
              reasons[index - 1] as (typeof DUPLICATE_MATCH_ORDER)[number],
            ),
      ),
    { message: "Match reasons must be distinct and in contract order" },
  )

export const patientDuplicatesRequestSchema = z.strictObject({
  fullName: fullNameSchema,
  birthDate: dateSchema.nullable().default(null),
  phoneE164: mobileSchema.nullable().default(null),
  nationalId: nationalIdSchema.nullable().default(null),
  excludeId: idSchema.optional(),
})

export const patientDuplicatesSchema = z.strictObject({
  data: z
    .array(
      z.strictObject({
        id: idSchema,
        fullName: fullNameSchema,
        matchedOn: patientDuplicateMatchesSchema,
      }),
    )
    .max(10),
})

export type PatientSex = z.infer<typeof patientSexSchema>
export type BloodGroup = z.infer<typeof bloodGroupSchema>
export type EmergencyContact = z.infer<typeof emergencyContactSchema>
export type PatientCreate = z.infer<typeof patientCreateSchema>
export type PatientPatch = z.infer<typeof patientPatchSchema>
export type Patient = z.infer<typeof patientSchema>
export type PatientList = z.infer<typeof patientListSchema>
export type PatientQuery = z.infer<typeof patientQuerySchema>
export type PatientDuplicateMatch = z.infer<typeof patientDuplicateMatchSchema>
export type PatientDuplicateMatches = z.infer<
  typeof patientDuplicateMatchesSchema
>
export type PatientDuplicatesRequest = z.infer<
  typeof patientDuplicatesRequestSchema
>
export type PatientDuplicates = z.infer<typeof patientDuplicatesSchema>
