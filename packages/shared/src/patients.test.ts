import { describe, expect, it } from "vitest"
import {
  normalizePatientName,
  patientCreateSchema,
  patientDuplicatesRequestSchema,
  patientDuplicatesSchema,
  patientListSchema,
  patientPatchSchema,
  patientQuerySchema,
  patientSchema,
} from "./patients.ts"

const patientId = "018f0f0f-0000-7000-8000-000000000001"
const otherPatientId = "018f0f0f-0000-7000-8000-000000000002"
const uuidV4 = "c8081953-2181-4436-8fc6-3c3c50ad50ab"
const phone = "+201000000000"
const nationalId = "12345678901234"

// Escapes are used for combining marks so each code point is explicit.
const ALEF_HAMZA_MARKS = "\u0623\u064E\u0625\u0650\u0622\u0671"
const MUWOOD_WORD = "\u0645\u064F\u0624\u0652\u0645\u0650\u0646\u064C"
const BIYA_WORD = "\u0628\u0650\u064A\u0626\u064E\u0629"
const FATA_WORD = "\u0641\u064E\u062A\u064E\u0649"
const JUZ_WORD = "\u062C\u064F\u0632\u0652\u0621"
const DISPLAY_MARKED =
  "\u0645\u064E\u0631\u0650\u064A\u0636 \u062A\u062C\u0631\u064A\u0628\u064A \u0623"

const validCreate = { fullName: "مريض", sex: "unknown" }
const validEmergency = { name: "قريب", phoneE164: phone }
const validPatient = {
  id: patientId,
  fullName: "مريض",
  sex: "female",
  birthDate: null,
  phoneE164: phone,
  nationalId,
  address: "القاهرة",
  bloodGroup: "O+",
  emergencyContact: validEmergency,
  createdAt: "2026-01-07T07:00:00.000Z",
  updatedAt: "2026-01-07T07:00:00.000Z",
}

describe("normalizePatientName", () => {
  it("applies the four documented lookup cases", () => {
    const messy = `  ${ALEF_HAMZA_MARKS}  ${MUWOOD_WORD}\t${BIYA_WORD}  ${FATA_WORD}  ${JUZ_WORD}  `
    expect(normalizePatientName(messy)).toBe(
      "\u0627\u0627\u0627\u0627 \u0645\u0648\u0645\u0646 \u0628\u064A\u064A\u0647 \u0641\u062A\u064A \u062C\u0632",
    )
    expect(normalizePatientName("\u0627\u0654")).toBe("\u0627")
    expect(
      normalizePatientName(
        "\u0645\u0640\u0631\u064A\u0640\u0636\u00A0\u062A\u062C\u0631\u064A\u0628\u064A",
      ),
    ).toBe("\u0645\u0631\u064A\u0636 \u062A\u062C\u0631\u064A\u0628\u064A")
    expect(normalizePatientName("  TEST   A  ")).toBe("test a")
  })

  it("is idempotent for the documented outputs", () => {
    const inputs = [
      `  ${ALEF_HAMZA_MARKS}  ${MUWOOD_WORD}\t${BIYA_WORD}  ${FATA_WORD}  ${JUZ_WORD}  `,
      "\u0627\u0654",
      "\u0645\u0640\u0631\u064A\u0640\u0636\u00A0\u062A\u062C\u0631\u064A\u0628\u064A",
      "  TEST   A  ",
      "مريض ٢",
      "مريض ۲",
    ]
    for (const input of inputs) {
      const once = normalizePatientName(input)
      expect(normalizePatientName(once)).toBe(once)
    }
    expect(normalizePatientName("مريض ٠١٢٣٤٥٦٧٨٩")).toBe("مريض 0123456789")
    expect(normalizePatientName("مريض ۰۱۲۳۴۵۶۷۸۹")).toBe("مريض 0123456789")
  })

  it.each([
    ["\u0623", "\u0627"],
    ["\u0625", "\u0627"],
    ["\u0622", "\u0627"],
    ["\u0671", "\u0627"],
    ["\u0624", "\u0648"],
    ["\u0626", "\u064A"],
    ["\u0621", ""],
    ["\u0629", "\u0647"],
    ["\u0649", "\u064A"],
    ["\u0640", ""],
  ])("maps %s to the documented lookup form", (input, expected) => {
    expect(normalizePatientName(input)).toBe(expected)
  })

  it("strips Arabic marks but keeps non-Arabic combining marks", () => {
    expect(normalizePatientName("e\u0301")).toBe("e\u0301".normalize("NFC"))
    expect(normalizePatientName("\u064E\u0645")).toBe("\u0645")
  })

  it("folds ASCII case and reduces the empty-after-fold input to empty", () => {
    expect(normalizePatientName("\u064F\u0640\u0621")).toBe("")
    expect(normalizePatientName("ABC")).toBe("abc")
  })
})

describe("patient create", () => {
  it("keeps marks in the display name and defaults nullable fields", () => {
    expect(
      patientCreateSchema.parse({
        fullName: `  ${DISPLAY_MARKED}  `,
        sex: "unknown",
      }),
    ).toEqual({
      fullName: DISPLAY_MARKED,
      sex: "unknown",
      birthDate: null,
      phoneE164: null,
      nationalId: null,
      address: null,
      bloodGroup: null,
      emergencyContact: null,
    })
  })

  it("stores the display name in NFC without folding", () => {
    expect(
      patientCreateSchema.parse({
        fullName: "\u0627\u0654 Ali",
        sex: "male",
      }).fullName,
    ).toBe("\u0623 Ali")
  })

  it("rejects a name whose lookup form is empty", () => {
    expect(
      patientCreateSchema.safeParse({
        fullName: "\u064F\u0640\u0621",
        sex: "unknown",
      }).success,
    ).toBe(false)
  })

  it("enforces the 1 to 160 name length on the trimmed value", () => {
    expect(
      patientCreateSchema.safeParse({ ...validCreate, fullName: "   " })
        .success,
    ).toBe(false)
    expect(
      patientCreateSchema.safeParse({
        ...validCreate,
        fullName: "أ".repeat(160),
      }).success,
    ).toBe(true)
    expect(
      patientCreateSchema.safeParse({
        ...validCreate,
        fullName: "أ".repeat(161),
      }).success,
    ).toBe(false)
  })

  it.each([
    ["NUL", "\u0000"],
    ["BEL", "\u0007"],
    ["tab", "\tA"],
    ["DEL", "\u007F"],
    ["C1 NEL", "\u0085"],
    ["RLO", "\u202E"],
    ["LRI", "\u2066"],
    ["PDI", "\u2069"],
  ])("rejects %s in names", (_label, control) => {
    expect(
      patientCreateSchema.safeParse({
        ...validCreate,
        fullName: `A${control}B`,
      }).success,
    ).toBe(false)
  })

  it("accepts a valid mobile, ASCII national id and a valid leap date", () => {
    expect(
      patientCreateSchema.parse({
        ...validCreate,
        phoneE164: phone,
        nationalId,
        birthDate: "2024-02-29",
      }),
    ).toMatchObject({ phoneE164: phone, nationalId, birthDate: "2024-02-29" })
  })

  it("rejects local mobile, Arabic-Indic national id and invalid leap date", () => {
    expect(
      patientCreateSchema.safeParse({
        ...validCreate,
        phoneE164: "01000000000",
      }).success,
    ).toBe(false)
    expect(
      patientCreateSchema.safeParse({
        ...validCreate,
        nationalId:
          "\u0661\u0662\u0663\u0664\u0665\u0666\u0667\u0668\u0669\u0660\u0661\u0662\u0663\u0664",
      }).success,
    ).toBe(false)
    expect(
      patientCreateSchema.safeParse({ ...validCreate, birthDate: "2026-02-29" })
        .success,
    ).toBe(false)
  })

  it("rejects unknown nested keys, bad blood groups and supplied derived keys", () => {
    expect(
      patientCreateSchema.safeParse({
        ...validCreate,
        emergencyContact: { ...validEmergency, relation: "أخ" },
      }).success,
    ).toBe(false)
    expect(
      patientCreateSchema.safeParse({ ...validCreate, bloodGroup: "C+" })
        .success,
    ).toBe(false)
    expect(
      patientCreateSchema.safeParse({ ...validCreate, clinicId: patientId })
        .success,
    ).toBe(false)
    expect(
      patientCreateSchema.safeParse({
        ...validCreate,
        fullNameNormalized: "x",
      }).success,
    ).toBe(false)
  })

  it("rejects control characters in the emergency contact name", () => {
    expect(
      patientCreateSchema.safeParse({
        ...validCreate,
        emergencyContact: { name: "قريب\u202E", phoneE164: phone },
      }).success,
    ).toBe(false)
  })

  it("accepts the blood group enumeration", () => {
    for (const bloodGroup of [
      "A+",
      "A-",
      "B+",
      "B-",
      "AB+",
      "AB-",
      "O+",
      "O-",
    ]) {
      expect(
        patientCreateSchema.parse({ ...validCreate, bloodGroup }).bloodGroup,
      ).toBe(bloodGroup)
    }
  })
})

describe("patient patch", () => {
  it("changes only the supplied nullable key without defaults", () => {
    expect(patientPatchSchema.parse({ birthDate: null })).toEqual({
      birthDate: null,
    })
  })

  it("rejects an empty patch and unknown keys", () => {
    expect(patientPatchSchema.safeParse({}).success).toBe(false)
    expect(patientPatchSchema.safeParse({ clinicId: patientId }).success).toBe(
      false,
    )
  })

  it("normalizes display names and keeps fullName non-nullable", () => {
    expect(patientPatchSchema.parse({ fullName: "  تجريبي  " })).toEqual({
      fullName: "تجريبي",
    })
    expect(patientPatchSchema.safeParse({ fullName: null }).success).toBe(false)
  })
})

describe("patient DTO and list", () => {
  it("accepts a complete patient and rejects the normalized name", () => {
    expect(patientSchema.parse(validPatient)).toEqual(validPatient)
    expect(
      patientSchema.safeParse({ ...validPatient, fullNameNormalized: "مريض" })
        .success,
    ).toBe(false)
  })

  it("requires every nullable DTO key to be present", () => {
    const { birthDate: _omitted, ...withoutBirthDate } = validPatient
    expect(patientSchema.safeParse(withoutBirthDate).success).toBe(false)
  })

  it("wraps patients in the base pagination list shape", () => {
    expect(
      patientListSchema.parse({
        data: [validPatient],
        page: 1,
        pageSize: 20,
        total: 1,
      }).data,
    ).toHaveLength(1)
  })
})

describe("patient query", () => {
  it("defaults to page 1 and size 20 for an empty query", () => {
    expect(patientQuerySchema.parse({})).toEqual({ page: 1, pageSize: 20 })
  })

  it("trims q and keeps only the trimmed value", () => {
    expect(patientQuerySchema.parse({ q: "  تجريبي  " })).toEqual({
      page: 1,
      pageSize: 20,
      q: "تجريبي",
    })
  })

  it("rejects whitespace-only q, leading-zero pages, long q and unknown keys", () => {
    expect(patientQuerySchema.safeParse({ q: "   " }).success).toBe(false)
    expect(patientQuerySchema.safeParse({ page: "01" }).success).toBe(false)
    expect(patientQuerySchema.safeParse({ q: "x".repeat(161) }).success).toBe(
      false,
    )
    expect(patientQuerySchema.safeParse({ filter: "x" }).success).toBe(false)
  })
})

describe("patient duplicates", () => {
  it("accepts a strict request with defaults and an optional excludeId", () => {
    expect(patientDuplicatesRequestSchema.parse({ fullName: "مريض" })).toEqual({
      fullName: "مريض",
      birthDate: null,
      phoneE164: null,
      nationalId: null,
    })
    expect(
      patientDuplicatesRequestSchema.parse({
        fullName: "مريض",
        excludeId: otherPatientId,
      }).excludeId,
    ).toBe(otherPatientId)
  })

  it("rejects unknown request keys and a non-UUIDv7 excludeId", () => {
    expect(
      patientDuplicatesRequestSchema.safeParse({
        fullName: "مريض",
        clinicId: patientId,
      }).success,
    ).toBe(false)
    expect(
      patientDuplicatesRequestSchema.safeParse({
        fullName: "مريض",
        excludeId: uuidV4,
      }).success,
    ).toBe(false)
  })

  it("returns at most ten rows, each with distinct reasons in contract order", () => {
    const row = {
      id: patientId,
      fullName: "مريض",
      matchedOn: ["nationalId", "fullNameAndBirthDate"],
    }
    expect(
      patientDuplicatesSchema.parse({
        data: [
          {
            ...row,
            matchedOn: ["nationalId", "phoneE164", "fullNameAndBirthDate"],
          },
        ],
      }).data,
    ).toHaveLength(1)
    for (const matchedOn of [
      [],
      ["phoneE164", "nationalId"],
      ["nationalId", "nationalId"],
      ["email"],
      ["nationalId", "phoneE164", "fullNameAndBirthDate", "nationalId"],
    ]) {
      expect(
        patientDuplicatesSchema.safeParse({ data: [{ ...row, matchedOn }] })
          .success,
      ).toBe(false)
    }
    expect(patientDuplicatesSchema.parse({ data: [row] }).data).toHaveLength(1)
    expect(
      patientDuplicatesSchema.safeParse({
        data: Array.from({ length: 11 }, () => row),
      }).success,
    ).toBe(false)
  })
})
