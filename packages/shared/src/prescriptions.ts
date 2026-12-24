import { z } from "zod"
import { dateSchema, idSchema, instantSchema, pageQuerySchema } from "./base.ts"

// Pure contracts and a synthetic safety helper. It has no therapeutic
// recommendations and uses no real interaction data. Clinical rules and
// catalogs need clinician approval before any real record uses them.

export const ALLERGY_STATUSES = ["unknown", "none_known", "recorded"] as const
export const CHECK_KINDS = [
  "allergy",
  "interaction",
  "unverified",
  "allergies_unrecorded",
] as const
export const CHECK_SEVERITIES = ["block", "warn"] as const
export const PAPER_SIZES = ["a5", "a4"] as const
export const MAX_ITEMS = 20

export type AllergyStatus = (typeof ALLERGY_STATUSES)[number]
export type CheckKind = (typeof CHECK_KINDS)[number]
export type CheckSeverity = (typeof CHECK_SEVERITIES)[number]

function trimmedText(min: number, max: number) {
  return z.string().trim().min(min).max(max)
}

const itemFieldSchema = trimmedText(1, 120)

export const prescriptionItemSchema = z
  .strictObject({
    drugId: idSchema.nullable(),
    freeText: itemFieldSchema.nullable(),
    dose: itemFieldSchema,
    frequency: itemFieldSchema,
    duration: itemFieldSchema,
    route: itemFieldSchema.nullable(),
  })
  .superRefine((value, context) => {
    const hasDrug = value.drugId !== null
    const hasFreeText = value.freeText !== null
    if (hasDrug === hasFreeText) {
      context.addIssue({
        code: "custom",
        message: "exactly one of drugId or freeText is required",
        path: ["drugId"],
      })
    }
  })

export type PrescriptionItemInput = z.infer<typeof prescriptionItemSchema>

export const prescriptionPutSchema = z.strictObject({
  expectedUpdatedAt: instantSchema.nullable(),
  advice: z.string().trim().max(2000).nullable(),
  nextVisitDate: dateSchema.nullable(),
  items: z.array(prescriptionItemSchema).min(1).max(MAX_ITEMS),
})

export type PrescriptionPut = z.infer<typeof prescriptionPutSchema>

export const prescriptionCheckSchema = z.strictObject({
  kind: z.enum(CHECK_KINDS),
  severity: z.enum(CHECK_SEVERITIES),
  positions: z.array(z.int().min(1)),
})

export type PrescriptionCheck = z.infer<typeof prescriptionCheckSchema>

export const prescriptionItemDtoSchema = z.strictObject({
  id: idSchema,
  position: z.int().min(1),
  drugId: idSchema.nullable(),
  freeText: z.string().nullable(),
  dose: z.string(),
  frequency: z.string(),
  duration: z.string(),
  route: z.string().nullable(),
  drugLabel: z
    .strictObject({
      nameAr: z.string().nullable(),
      nameEn: z.string().nullable(),
    })
    .nullable(),
})

export const prescriptionDtoSchema = z.strictObject({
  id: idSchema,
  visitId: idSchema,
  patientId: idSchema,
  providerId: idSchema,
  branchId: idSchema.nullable(),
  visitAt: instantSchema,
  advice: z.string().nullable(),
  nextVisitDate: dateSchema.nullable(),
  printedAt: instantSchema.nullable(),
  updatedAt: instantSchema,
  items: z.array(prescriptionItemDtoSchema),
  checks: z.array(prescriptionCheckSchema),
})

export type PrescriptionDto = z.infer<typeof prescriptionDtoSchema>

export const drugSearchQuerySchema = pageQuerySchema.extend({
  q: trimmedText(1, 160),
})

export const drugListSchema = z.strictObject({
  data: z.array(
    z.strictObject({
      id: idSchema,
      nameAr: z.string().nullable(),
      nameEn: z.string().nullable(),
      // The search also describes the pack. Leaving these out of the contract
      // made the browser refuse every real answer.
      form: z.string().optional(),
      strength: z.string().optional(),
      edaRegNo: z.string().optional(),
    }),
  ),
  page: z.int().min(1),
  pageSize: z.int().min(1).max(100),
  total: z.int().min(0),
})

export const prescriptionPrintSchema = z.strictObject({
  paper: z.enum(PAPER_SIZES),
  expectedUpdatedAt: instantSchema.nullable(),
})

export type PrescriptionPrint = z.infer<typeof prescriptionPrintSchema>

export type SafetyItem = {
  readonly position: number
  // Resolved ingredient codes. Null means unresolved: an unknown drug or a
  // free-text item.
  readonly ingredientCodes: readonly string[] | null
}

export type SyntheticPair = {
  readonly a: string
  readonly b: string
  readonly severity: "severe" | "moderate" | "mild"
}

export type SafetyInput = {
  readonly items: readonly SafetyItem[]
  // Patient allergy ingredient codes. Null is an allergy with no code.
  readonly allergyCodes: readonly (string | null)[]
  readonly allergyStatus: AllergyStatus
  readonly pairs: readonly SyntheticPair[]
}

const KIND_ORDER: readonly CheckKind[] = CHECK_KINDS
const SEVERITY_ORDER: readonly CheckSeverity[] = CHECK_SEVERITIES

function comparePositions(a: readonly number[], b: readonly number[]): number {
  const length = Math.max(a.length, b.length)
  for (let index = 0; index < length; index += 1) {
    const left = a[index]
    const right = b[index]
    if (left === undefined) return -1
    if (right === undefined) return 1
    if (left !== right) return left - right
  }
  return 0
}

function compareChecks(a: PrescriptionCheck, b: PrescriptionCheck): number {
  const byPosition = comparePositions(a.positions, b.positions)
  if (byPosition !== 0) return byPosition
  const byKind = KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind)
  if (byKind !== 0) return byKind
  return SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity)
}

function pairSeverity(severity: SyntheticPair["severity"]): CheckSeverity {
  return severity === "severe" ? "block" : "warn"
}

export function evaluatePrescriptionChecks(
  input: SafetyInput,
): PrescriptionCheck[] {
  const found = new Map<string, PrescriptionCheck>()
  const add = (check: PrescriptionCheck) => {
    const key = `${check.kind}|${check.severity}|${check.positions.join(",")}`
    if (!found.has(key)) found.set(key, check)
  }

  const items = [...input.items].sort((a, b) => a.position - b.position)
  const allergySet = new Set(
    input.allergyCodes.filter((code): code is string => code !== null),
  )
  const hasUncodedAllergy = input.allergyCodes.some((code) => code === null)
  const allPositions = items.map((item) => item.position)

  if (input.allergyStatus === "unknown") {
    add({
      kind: "allergies_unrecorded",
      severity: "warn",
      positions: allPositions,
    })
  }

  for (const item of items) {
    const codes = item.ingredientCodes
    if (codes === null || hasUncodedAllergy) {
      add({ kind: "unverified", severity: "warn", positions: [item.position] })
    }
    if (codes?.some((code) => allergySet.has(code))) {
      add({ kind: "allergy", severity: "block", positions: [item.position] })
    }
  }

  for (let left = 0; left < items.length; left += 1) {
    for (let right = left + 1; right < items.length; right += 1) {
      const first = items[left]
      const second = items[right]
      if (first === undefined || second === undefined) continue
      const firstCodes = first.ingredientCodes ?? []
      const secondCodes = second.ingredientCodes ?? []
      for (const pair of input.pairs) {
        const matches =
          (firstCodes.includes(pair.a) && secondCodes.includes(pair.b)) ||
          (firstCodes.includes(pair.b) && secondCodes.includes(pair.a))
        if (matches) {
          add({
            kind: "interaction",
            severity: pairSeverity(pair.severity),
            positions: [first.position, second.position],
          })
        }
      }
    }
  }

  return [...found.values()].sort(compareChecks)
}
