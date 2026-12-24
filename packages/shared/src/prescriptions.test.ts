import { describe, expect, it } from "vitest"
import {
  drugListSchema,
  drugSearchQuerySchema,
  evaluatePrescriptionChecks,
  prescriptionItemSchema,
  prescriptionPrintSchema,
  prescriptionPutSchema,
} from "./prescriptions.ts"

const idA = "018f0000-0000-7000-8000-000000000001"
const instant = "2026-01-07T09:00:00.000Z"

const drugItem = {
  drugId: idA,
  freeText: null,
  dose: "1 tablet",
  frequency: "twice daily",
  duration: "5 days",
  route: null,
}

const freeItem = {
  drugId: null,
  freeText: "Synthetic remedy",
  dose: "1 unit",
  frequency: "once daily",
  duration: "3 days",
  route: "oral",
}

const putBase = {
  expectedUpdatedAt: null,
  advice: "Synthetic advice",
  nextVisitDate: null,
  items: [drugItem],
}

describe("prescription PUT contract", () => {
  it("accepts a null first revision and an exact instant for an existing one", () => {
    expect(prescriptionPutSchema.safeParse(putBase).success).toBe(true)
    expect(
      prescriptionPutSchema.safeParse({
        ...putBase,
        expectedUpdatedAt: instant,
      }).success,
    ).toBe(true)
    expect(
      prescriptionPutSchema.safeParse({
        ...putBase,
        expectedUpdatedAt: "2026-01-07T09:00:00Z",
      }).success,
    ).toBe(false)
  })

  it("requires between one and twenty items", () => {
    expect(
      prescriptionPutSchema.safeParse({ ...putBase, items: [] }).success,
    ).toBe(false)
    const twentyOne = Array.from({ length: 21 }, () => drugItem)
    expect(
      prescriptionPutSchema.safeParse({ ...putBase, items: twentyOne }).success,
    ).toBe(false)
    const twenty = Array.from({ length: 20 }, () => drugItem)
    expect(
      prescriptionPutSchema.safeParse({ ...putBase, items: twenty }).success,
    ).toBe(true)
  })

  it("rejects an item with both or neither source", () => {
    expect(
      prescriptionItemSchema.safeParse({ ...drugItem, freeText: "Synthetic" })
        .success,
    ).toBe(false)
    expect(
      prescriptionItemSchema.safeParse({ ...drugItem, drugId: null }).success,
    ).toBe(false)
  })

  it("rejects a client-supplied position", () => {
    expect(
      prescriptionItemSchema.safeParse({ ...drugItem, position: 1 }).success,
    ).toBe(false)
  })

  it("rejects a blank free-text item field", () => {
    expect(
      prescriptionItemSchema.safeParse({ ...freeItem, freeText: "   " })
        .success,
    ).toBe(false)
    expect(
      prescriptionItemSchema.safeParse({ ...freeItem, dose: "x".repeat(121) })
        .success,
    ).toBe(false)
  })

  it("accepts a free-text item", () => {
    expect(prescriptionItemSchema.safeParse(freeItem).success).toBe(true)
  })

  it("rejects a bad paper size in print input", () => {
    expect(
      prescriptionPrintSchema.safeParse({
        paper: "letter",
        expectedUpdatedAt: null,
      }).success,
    ).toBe(false)
    expect(
      prescriptionPrintSchema.safeParse({
        paper: "a5",
        expectedUpdatedAt: null,
      }).success,
    ).toBe(true)
  })

  it("trims the drug search query and rejects an empty one", () => {
    expect(
      drugSearchQuerySchema.parse({ q: "  Synth  ", page: "1", pageSize: "20" })
        .q,
    ).toBe("Synth")
    expect(drugSearchQuerySchema.safeParse({ q: "   " }).success).toBe(false)
  })
})

const items = [
  { position: 1, ingredientCodes: ["SYN-A"] },
  { position: 2, ingredientCodes: ["SYN-B"] },
  { position: 3, ingredientCodes: null },
]

const severeAB = [{ a: "SYN-A", b: "SYN-B", severity: "severe" as const }]

describe("synthetic safety helper", () => {
  it("returns the fixture result for a recorded allergy with a severe pair", () => {
    expect(
      evaluatePrescriptionChecks({
        items,
        allergyCodes: ["SYN-A"],
        allergyStatus: "recorded",
        pairs: severeAB,
      }),
    ).toEqual([
      { kind: "allergy", severity: "block", positions: [1] },
      { kind: "interaction", severity: "block", positions: [1, 2] },
      { kind: "unverified", severity: "warn", positions: [3] },
    ])
  })

  it("gives the same result regardless of item and pair order", () => {
    const forward = evaluatePrescriptionChecks({
      items,
      allergyCodes: ["SYN-A"],
      allergyStatus: "recorded",
      pairs: [
        { a: "SYN-A", b: "SYN-B", severity: "severe" },
        { a: "SYN-C", b: "SYN-D", severity: "mild" },
      ],
    })
    const reversed = evaluatePrescriptionChecks({
      items: [...items].reverse(),
      allergyCodes: ["SYN-A"],
      allergyStatus: "recorded",
      pairs: [
        { a: "SYN-C", b: "SYN-D", severity: "mild" },
        { a: "SYN-B", b: "SYN-A", severity: "severe" },
      ],
    })
    expect(reversed).toEqual(forward)
  })

  it("adds one unrecorded-allergy warning while the status is unknown", () => {
    const twoCoded = [
      { position: 1, ingredientCodes: ["SYN-C"] },
      { position: 2, ingredientCodes: ["SYN-D"] },
    ]
    expect(
      evaluatePrescriptionChecks({
        items: twoCoded,
        allergyCodes: ["SYN-A"],
        allergyStatus: "unknown",
        pairs: [],
      }),
    ).toEqual([
      { kind: "allergies_unrecorded", severity: "warn", positions: [1, 2] },
    ])
  })

  it("returns nothing for unmatched coded items when none are known", () => {
    const twoCoded = [
      { position: 1, ingredientCodes: ["SYN-C"] },
      { position: 2, ingredientCodes: ["SYN-D"] },
    ]
    expect(
      evaluatePrescriptionChecks({
        items: twoCoded,
        allergyCodes: [],
        allergyStatus: "none_known",
        pairs: [],
      }),
    ).toEqual([])
  })

  it("warns for moderate and mild pairs without blocking", () => {
    const result = evaluatePrescriptionChecks({
      items: [
        { position: 1, ingredientCodes: ["SYN-B"] },
        { position: 2, ingredientCodes: ["SYN-C"] },
      ],
      allergyCodes: [],
      allergyStatus: "none_known",
      pairs: [{ a: "SYN-B", b: "SYN-C", severity: "moderate" }],
    })
    expect(result).toEqual([
      { kind: "interaction", severity: "warn", positions: [1, 2] },
    ])
  })

  it("excludes a combination within one item from cross-item pairs", () => {
    expect(
      evaluatePrescriptionChecks({
        items: [{ position: 1, ingredientCodes: ["SYN-A", "SYN-B"] }],
        allergyCodes: [],
        allergyStatus: "none_known",
        pairs: severeAB,
      }),
    ).toEqual([])
  })

  it("warns for unknown drugs and free text per affected item", () => {
    expect(
      evaluatePrescriptionChecks({
        items: [
          { position: 1, ingredientCodes: null },
          { position: 2, ingredientCodes: null },
        ],
        allergyCodes: [],
        allergyStatus: "none_known",
        pairs: [],
      }),
    ).toEqual([
      { kind: "unverified", severity: "warn", positions: [1] },
      { kind: "unverified", severity: "warn", positions: [2] },
    ])
  })

  it("warns for every item when an allergy has no code", () => {
    expect(
      evaluatePrescriptionChecks({
        items: [{ position: 1, ingredientCodes: ["SYN-C"] }],
        allergyCodes: [null],
        allergyStatus: "recorded",
        pairs: [],
      }),
    ).toEqual([{ kind: "unverified", severity: "warn", positions: [1] }])
  })

  it("does not match a near-miss allergy code", () => {
    expect(
      evaluatePrescriptionChecks({
        items: [{ position: 1, ingredientCodes: ["SYN-A2"] }],
        allergyCodes: ["SYN-A"],
        allergyStatus: "recorded",
        pairs: [],
      }),
    ).toEqual([])
  })
})

describe("drug search results", () => {
  it("accepts an answer exactly as the API sends it", () => {
    const row = {
      id: "018f0f0f-0000-7000-8000-000000000001",
      nameAr: "دواء تجريبي أ",
      nameEn: "Synthetic Drug A",
      form: "synthetic tablet",
      strength: "synthetic",
      edaRegNo: "SYN-01",
    }
    const answer = { data: [row], page: 1, pageSize: 10, total: 1 }
    expect(drugListSchema.parse(answer)).toEqual(answer)
  })
})
