import { describe, expect, it } from "vitest"
import {
  serviceCreateSchema,
  serviceKindSchema,
  serviceListSchema,
  servicePatchSchema,
  serviceSchema,
} from "./services.ts"

const providerA = "018f0f0f-0000-7000-8000-000000000001"
const providerB = "018f0f0f-0000-7000-8000-000000000002"
const createInput = {
  nameAr: "  كشف  ",
  kind: "consultation",
  durationMin: 30,
  pricePiastres: 125050,
}
const validService = {
  id: "018f0f0f-0000-7000-8000-000000000003",
  nameAr: "كشف",
  nameEn: null,
  kind: "consultation",
  durationMin: 30,
  pricePiastres: 125050,
  onlineVisible: false,
  providerIds: [providerA, providerB],
  createdAt: "2026-12-23T10:00:00.123Z",
  updatedAt: "2026-12-23T10:00:00.123Z",
}
const tooManyProviders = Array.from(
  { length: 51 },
  (_, index) =>
    `018f0f0f-0000-7000-8000-${String(index + 1).padStart(12, "0")}`,
)

describe("service kind", () => {
  it.each(["consultation", "follow_up", "procedure"])("accepts %s", (kind) => {
    expect(serviceKindSchema.parse(kind)).toBe(kind)
  })
  it("rejects unknown kinds", () => {
    expect(serviceKindSchema.safeParse("other").success).toBe(false)
  })
})

describe("service create input", () => {
  it("trims nameAr and applies only create defaults", () => {
    expect(serviceCreateSchema.parse(createInput)).toEqual({
      nameAr: "كشف",
      nameEn: null,
      kind: "consultation",
      durationMin: 30,
      pricePiastres: 125050,
      onlineVisible: false,
      providerIds: [],
    })
  })

  it("accepts duration boundaries and trims nameEn", () => {
    expect(
      serviceCreateSchema.parse({
        ...createInput,
        nameEn: " Consultation ",
        durationMin: 5,
      }),
    ).toMatchObject({ nameEn: "Consultation", durationMin: 5 })
    expect(
      serviceCreateSchema.parse({ ...createInput, durationMin: 240 })
        .durationMin,
    ).toBe(240)
  })

  const invalidCases: readonly (readonly [string, Record<string, unknown>])[] =
    [
      ["blank Arabic name", { nameAr: "  " }],
      ["long Arabic name", { nameAr: "x".repeat(121) }],
      ["blank English name", { nameEn: "  " }],
      ["duration not divisible by five", { durationMin: 7 }],
      ["duration above maximum", { durationMin: 241 }],
      ["fractional duration", { durationMin: 30.5 }],
      ["negative price", { pricePiastres: -1 }],
      ["unknown kind", { kind: "other" }],
      ["duplicate providers", { providerIds: [providerA, providerA] }],
      ["invalid provider id", { providerIds: ["not-a-uuid"] }],
      ["more than 50 providers", { providerIds: tooManyProviders }],
      ["injected clinic id", { clinicId: providerA }],
    ]
  it.each(invalidCases)("rejects %s", (_name, fields) => {
    expect(
      serviceCreateSchema.safeParse({ ...createInput, ...fields }).success,
    ).toBe(false)
  })

  it("preserves unsorted provider order and allows 50 distinct ids", () => {
    const ids = [providerB, providerA]
    expect(
      serviceCreateSchema.parse({ ...createInput, providerIds: ids })
        .providerIds,
    ).toEqual(ids)
    expect(servicePatchSchema.parse({ providerIds: ids }).providerIds).toEqual(
      ids,
    )
    expect(
      serviceCreateSchema.safeParse({
        ...createInput,
        providerIds: tooManyProviders.slice(0, 50),
      }).success,
    ).toBe(true)
  })
})

describe("service patch input", () => {
  it("requires a defined field and applies no create defaults", () => {
    expect(servicePatchSchema.safeParse({}).success).toBe(false)
    expect(servicePatchSchema.safeParse({ nameAr: undefined }).success).toBe(
      false,
    )
    expect(servicePatchSchema.parse({ nameEn: null, providerIds: [] })).toEqual(
      {
        nameEn: null,
        providerIds: [],
      },
    )
  })

  it("validates supplied values and rejects extra fields", () => {
    expect(servicePatchSchema.parse({ onlineVisible: false })).toEqual({
      onlineVisible: false,
    })
    expect(servicePatchSchema.safeParse({ nameAr: "  " }).success).toBe(false)
    expect(servicePatchSchema.safeParse({ durationMin: 241 }).success).toBe(
      false,
    )
    expect(servicePatchSchema.safeParse({ clinicId: providerA }).success).toBe(
      false,
    )
  })
})

describe("service output", () => {
  it("accepts the complete strict DTO", () => {
    expect(serviceSchema.parse(validService)).toEqual(validService)
  })

  const invalidServices = [
    { ...validService, providerIds: undefined },
    { ...validService, id: "c8081953-2181-4436-8fc6-3c3c50ad50ab" },
    { ...validService, createdAt: "2026-02-29T10:00:00.123Z" },
    { ...validService, clinicId: providerA, deletedAt: null },
  ]
  it.each(invalidServices)(
    "rejects incomplete or invalid DTOs: %o",
    (value) => {
      expect(serviceSchema.safeParse(value).success).toBe(false)
    },
  )
})

describe("service list output", () => {
  it("accepts an empty list with valid pagination", () => {
    expect(
      serviceListSchema.parse({ data: [], page: 1, pageSize: 20, total: 0 }),
    ).toEqual({ data: [], page: 1, pageSize: 20, total: 0 })
  })

  const invalidLists = [
    { data: [], page: 0, pageSize: 20, total: 0 },
    { data: [], page: 1_000_001, pageSize: 20, total: 0 },
    { data: [], page: 1.5, pageSize: 20, total: 0 },
    { data: [], page: 1, pageSize: 101, total: 0 },
    { data: [], page: 1, pageSize: 20, total: -1 },
    { data: [], page: 1, pageSize: 20, total: 0.5 },
    { data: [], page: 1, pageSize: 20, total: Number.MAX_SAFE_INTEGER + 1 },
    {
      data: [{ ...validService, clinicId: providerA }],
      page: 1,
      pageSize: 20,
      total: 1,
    },
  ]
  it.each(invalidLists)("rejects invalid pagination or data: %o", (input) => {
    expect(serviceListSchema.safeParse(input).success).toBe(false)
  })
})
