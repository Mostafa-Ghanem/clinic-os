import { describe, expect, it } from "vitest"
import type { CatalogFacts } from "./repo.ts"
import {
  blockDetails,
  changedFields,
  evaluateSafety,
  nextStamp,
  toMillis,
} from "./service.ts"

const DRUG_A = "018f0f0f-0000-7000-8000-00000000f601"
const DRUG_B = "018f0f0f-0000-7000-8000-00000000f602"
const DRUG_RETIRED = "018f0f0f-0000-7000-8000-00000000f603"

const facts: CatalogFacts = {
  activeDrugIds: new Set([DRUG_A, DRUG_B]),
  ingredientsByDrug: new Map([
    [DRUG_A, ["SYN-A"]],
    [DRUG_B, ["SYN-B"]],
  ]),
  allergyCodes: ["SYN-A"],
  pairs: [{ a: "SYN-A", b: "SYN-B", severity: "severe" }],
}

describe("prescription pure rules", () => {
  it("advances the stamp by at least 1ms past the stored value", () => {
    expect(nextStamp(1000, 900)).toBe(1000)
    expect(nextStamp(1000, 1000)).toBe(1001)
    expect(nextStamp(1000, 1500)).toBe(1501)
  })

  it("reads database timestamps as UTC milliseconds", () => {
    expect(toMillis("2026-01-07 10:00:00.123+00")).toBe(
      Date.parse("2026-01-07T10:00:00.123Z"),
    )
  })

  it("names only the changed fields, sorted", () => {
    const base = {
      advice: null,
      nextVisitDate: null,
      items: [[DRUG_A, null, "1", "daily", "5d", null]] as const,
    }
    expect(changedFields(null, base)).toEqual([
      "advice",
      "items",
      "nextVisitDate",
    ])
    expect(changedFields(base, { ...base, advice: "اشرب الماء" })).toEqual([
      "advice",
    ])
    expect(
      changedFields(base, {
        ...base,
        items: [[DRUG_B, null, "1", "daily", "5d", null]] as const,
      }),
    ).toEqual(["items"])
  })

  it("blocks an allergy at the blocked item's index", () => {
    const checks = evaluateSafety(
      facts,
      [
        { position: 1, drugId: DRUG_A },
        { position: 2, drugId: DRUG_B },
      ],
      "recorded",
    )
    expect(blockDetails(checks)).toEqual(
      expect.arrayContaining([
        { path: "body.items.0", code: "allergy" },
        { path: "body.items.0", code: "interaction" },
        { path: "body.items.1", code: "interaction" },
      ]),
    )
  })

  it("warns, without blocking, when the allergy status is unknown", () => {
    const checks = evaluateSafety(
      facts,
      [{ position: 1, drugId: DRUG_B }],
      "unknown",
    )
    expect(checks).toEqual([
      { kind: "allergies_unrecorded", severity: "warn", positions: [1] },
    ])
    expect(blockDetails(checks)).toEqual([])
  })

  it("reads a retired or free-text item as unverified, never as blocked", () => {
    const checks = evaluateSafety(
      facts,
      [
        { position: 1, drugId: DRUG_RETIRED },
        { position: 2, drugId: null },
      ],
      "none_known",
    )
    expect(checks).toEqual([
      { kind: "unverified", severity: "warn", positions: [1] },
      { kind: "unverified", severity: "warn", positions: [2] },
    ])
    expect(blockDetails(checks)).toEqual([])
  })
})
