import { describe, expect, it } from "vitest"
import {
  diagnosesSchema,
  icdSearchQuerySchema,
  visitCreateSchema,
  visitFullSchema,
  visitPatchSchema,
  visitViewFor,
  visitVitalsSchema,
  vitalsSchema,
} from "./visits.ts"

const idA = "018f0000-0000-7000-8000-000000000001"
const idB = "018f0000-0000-7000-8000-000000000002"
const instant = "2026-01-07T09:00:00.000Z"

const nullVitals = {
  bpSys: null,
  bpDia: null,
  pulse: null,
  tempC: null,
  spo2: null,
  weightKg: null,
  heightCm: null,
}

const visitCommon = {
  id: idA,
  providerId: idB,
  providerName: "Synthetic Provider",
  appointmentId: null,
  version: 1,
  createdAt: instant,
  updatedAt: instant,
  vitals: nullVitals,
}

const fullVisit = {
  ...visitCommon,
  view: "full",
  complaint: null,
  history: null,
  exam: null,
  plan: null,
  nextVisitDate: null,
  diagnoses: [],
}

describe("visit create", () => {
  it("defaults the appointment to null", () => {
    expect(visitCreateSchema.parse({ providerId: idA })).toEqual({
      providerId: idA,
      appointmentId: null,
    })
  })
})

describe("vital bounds", () => {
  it.each([
    ["bpSys", 30, 300, 29, 301],
    ["bpDia", 15, 200, 14, 201],
    ["pulse", 10, 300, 9, 301],
    ["spo2", 0, 100, -1, 101],
  ])("bounds %s at %s and %s", (field, low, high, below, above) => {
    expect(
      vitalsSchema.safeParse({ ...nullVitals, [field]: low }).success,
    ).toBe(true)
    expect(
      vitalsSchema.safeParse({ ...nullVitals, [field]: high }).success,
    ).toBe(true)
    expect(
      vitalsSchema.safeParse({ ...nullVitals, [field]: below }).success,
    ).toBe(false)
    expect(
      vitalsSchema.safeParse({ ...nullVitals, [field]: above }).success,
    ).toBe(false)
  })

  it.each([
    ["tempC", "20.0", "50.0", "19.9", "50.1"],
    ["weightKg", "0.10", "700.00", "0.09", "700.01"],
    ["heightCm", "10.0", "300.0", "9.9", "300.1"],
  ])("bounds decimal %s", (field, low, high, below, above) => {
    expect(
      vitalsSchema.safeParse({ ...nullVitals, [field]: low }).success,
    ).toBe(true)
    expect(
      vitalsSchema.safeParse({ ...nullVitals, [field]: high }).success,
    ).toBe(true)
    expect(
      vitalsSchema.safeParse({ ...nullVitals, [field]: below }).success,
    ).toBe(false)
    expect(
      vitalsSchema.safeParse({ ...nullVitals, [field]: above }).success,
    ).toBe(false)
  })

  it("accepts the canonical examples", () => {
    expect(
      vitalsSchema.safeParse({
        bpSys: 120,
        bpDia: 80,
        pulse: 75,
        tempC: "36.5",
        spo2: 98,
        weightKg: "70.00",
        heightCm: "170.0",
      }).success,
    ).toBe(true)
  })

  it("rejects non-canonical or non-string decimals", () => {
    const withTemp = (tempC: unknown) =>
      vitalsSchema.safeParse({ ...nullVitals, tempC }).success
    expect(withTemp("36.50")).toBe(false)
    expect(withTemp(36.5)).toBe(false)
    expect(withTemp("1e2")).toBe(false)
  })

  it("rejects bpSys below bpDia and accepts all-null vitals", () => {
    expect(
      vitalsSchema.safeParse({ ...nullVitals, bpSys: 80, bpDia: 120 }).success,
    ).toBe(false)
    expect(vitalsSchema.safeParse(nullVitals).success).toBe(true)
  })

  it("rejects an unknown vital key and a missing vital key", () => {
    expect(vitalsSchema.safeParse({ ...nullVitals, glucose: 90 }).success).toBe(
      false,
    )
    const { heightCm: _heightCm, ...partial } = nullVitals
    expect(vitalsSchema.safeParse(partial).success).toBe(false)
  })
})

describe("visit patch", () => {
  it("rejects an expectedVersion outside the signed 32-bit range", () => {
    expect(
      visitPatchSchema.safeParse({ expectedVersion: 0, plan: "Synthetic" })
        .success,
    ).toBe(false)
    expect(
      visitPatchSchema.safeParse({
        expectedVersion: 2147483648,
        plan: "Synthetic",
      }).success,
    ).toBe(false)
  })

  it("requires at least one edit beyond expectedVersion", () => {
    expect(visitPatchSchema.safeParse({ expectedVersion: 1 }).success).toBe(
      false,
    )
    expect(
      visitPatchSchema.safeParse({ expectedVersion: 1, diagnoses: [] }).success,
    ).toBe(true)
  })

  it("rejects client customJson", () => {
    expect(
      visitPatchSchema.safeParse({
        expectedVersion: 1,
        customJson: { any: "value" },
      }).success,
    ).toBe(false)
  })

  it("rejects a blank note", () => {
    expect(
      visitPatchSchema.safeParse({ expectedVersion: 1, complaint: "   " })
        .success,
    ).toBe(false)
  })
})

describe("diagnoses", () => {
  it("rejects two primary diagnoses", () => {
    expect(
      diagnosesSchema.safeParse([
        { icd10Code: "A00", text: "Synthetic one", isPrimary: true },
        { icd10Code: "B00", text: "Synthetic two", isPrimary: true },
      ]).success,
    ).toBe(false)
  })

  it("rejects a duplicate code and text pair", () => {
    expect(
      diagnosesSchema.safeParse([
        { icd10Code: "A00", text: "Synthetic", isPrimary: false },
        { icd10Code: "A00", text: "  synthetic ", isPrimary: false },
      ]).success,
    ).toBe(false)
  })

  it("rejects more than twenty diagnoses and an invalid code", () => {
    const many = Array.from({ length: 21 }, (_, index) => ({
      icd10Code: null,
      text: `Synthetic ${index}`,
      isPrimary: false,
    }))
    expect(diagnosesSchema.safeParse(many).success).toBe(false)
    expect(
      diagnosesSchema.safeParse([
        { icd10Code: "a00", text: "Synthetic", isPrimary: false },
      ]).success,
    ).toBe(false)
  })

  it("accepts an empty list that clears diagnoses", () => {
    expect(diagnosesSchema.safeParse([]).success).toBe(true)
  })
})

describe("visit projections", () => {
  it("parses a full visit", () => {
    expect(visitFullSchema.safeParse(fullVisit).success).toBe(true)
  })

  it("rejects a visit without createdAt", () => {
    const { createdAt: _createdAt, ...withoutCreatedAt } = fullVisit
    expect(visitFullSchema.safeParse(withoutCreatedAt).success).toBe(false)
  })

  it("rejects clinical text in a vitals-only projection", () => {
    expect(
      visitVitalsSchema.safeParse({
        ...visitCommon,
        view: "vitals",
        complaint: "Synthetic",
      }).success,
    ).toBe(false)
    expect(
      visitVitalsSchema.safeParse({
        ...visitCommon,
        view: "vitals",
        diagnoses: [],
      }).success,
    ).toBe(false)
    expect(
      visitVitalsSchema.safeParse({ ...visitCommon, view: "vitals" }).success,
    ).toBe(true)
  })
})

describe("visibility by role", () => {
  it("gives owner and doctor full reads", () => {
    expect(visitViewFor({ role: "owner", active: true })).toBe("full")
    expect(visitViewFor({ role: "doctor", active: true })).toBe("full")
  })

  it("gives nurse the vitals projection only", () => {
    expect(visitViewFor({ role: "nurse", active: true })).toBe("vitals")
  })

  it.each(["secretary", "accountant", "branch_manager"] as const)(
    "denies %s",
    (role) => {
      expect(visitViewFor({ role, active: true })).toBeNull()
    },
  )

  it("denies an inactive owner", () => {
    expect(visitViewFor({ role: "owner", active: false })).toBeNull()
  })
})

describe("ICD search query", () => {
  it("trims the query and rejects an empty one", () => {
    expect(
      icdSearchQuerySchema.parse({ q: "  cough  ", page: "1", pageSize: "20" })
        .q,
    ).toBe("cough")
    expect(icdSearchQuerySchema.safeParse({ q: "   " }).success).toBe(false)
  })
})
