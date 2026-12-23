import { describe, expect, it } from "vitest"
import {
  ALLERGY_SEVERITIES,
  ATTACHMENT_KINDS,
  ATTACHMENT_MIMES,
  ATTACHMENT_UPLOAD_KINDS,
  AUDIT_ACTIONS,
  AUDIT_ENTITIES,
  AUDIT_ROLES,
  allergyCreateSchema,
  allergySchema,
  allergySeveritySchema,
  allergyStatusSchema,
  attachmentKindSchema,
  attachmentListSchema,
  attachmentMimeSchema,
  attachmentSchema,
  attachmentUploadKindSchema,
  auditActionSchema,
  auditEntitySchema,
  auditEventListSchema,
  auditEventSchema,
  auditSummarySchema,
  CONDITION_STATUSES,
  CONSENT_ITEM_KEYS,
  conditionCreateSchema,
  conditionPatchSchema,
  conditionSchema,
  conditionStatusSchema,
  consentCreateSchema,
  consentListSchema,
  consentSchema,
  healthSchema,
  MAX_ATTACHMENT_SIZE_BYTES,
  MEDICAL_ACCESS_SOURCES,
  medicalAccessListSchema,
  medicalAccessSchema,
  medicalAccessSourceSchema,
  PAYMENT_METHODS,
  WAITING_STATUSES,
  waitingSnapshotSchema,
  waitingStatusSchema,
} from "./patient-records.ts"

const ID_1 = "018f0f0f-0000-7000-8000-000000000001"
const ID_2 = "018f0f0f-0000-7000-8000-000000000002"
const INSTANT = "2026-12-23T10:00:00.000Z"

const canonicalConsentItems = CONSENT_ITEM_KEYS.map((key, index) => ({
  key,
  accepted: index % 2 === 0,
}))

const sampleAllergy = {
  id: ID_1,
  substanceText: "Penicillin",
  substanceCode: "ATC-J01C",
  reaction: "Rash",
  severity: "moderate" as const,
  createdAt: INSTANT,
}

const sampleCondition = {
  id: ID_2,
  text: "Type 2 diabetes",
  icd10Code: "E11.9",
  onsetDate: "2024-05-01",
  status: "active" as const,
  createdAt: INSTANT,
}

describe("health contracts", () => {
  it("applies defaults and checks every allergy enum and text bound", () => {
    expect(
      allergyCreateSchema.parse({ substanceText: "  Penicillin  " }),
    ).toEqual({
      substanceText: "Penicillin",
      substanceCode: null,
      reaction: null,
      severity: "unknown",
    })

    for (const severity of ALLERGY_SEVERITIES) {
      expect(allergySeveritySchema.parse(severity)).toBe(severity)
    }

    expect(
      allergyCreateSchema.safeParse({ substanceText: "a".repeat(200) }).success,
    ).toBe(true)
    expect(
      allergyCreateSchema.safeParse({ substanceText: "a".repeat(201) }).success,
    ).toBe(false)
    expect(
      allergyCreateSchema.safeParse({ substanceText: "   " }).success,
    ).toBe(false)
    expect(
      allergyCreateSchema.safeParse({
        substanceText: "A",
        substanceCode: "c".repeat(64),
      }).success,
    ).toBe(true)
    expect(
      allergyCreateSchema.safeParse({
        substanceText: "A",
        substanceCode: "c".repeat(65),
      }).success,
    ).toBe(false)
    expect(
      allergyCreateSchema.safeParse({ substanceText: "A", substanceCode: " " })
        .success,
    ).toBe(false)
    expect(
      allergyCreateSchema.safeParse({
        substanceText: "A",
        reaction: "r".repeat(300),
      }).success,
    ).toBe(true)
    expect(
      allergyCreateSchema.safeParse({
        substanceText: "A",
        reaction: "r".repeat(301),
      }).success,
    ).toBe(false)
    expect(
      allergyCreateSchema.safeParse({ substanceText: "A", reaction: "" })
        .success,
    ).toBe(false)
    expect(allergySchema.parse(sampleAllergy)).toEqual(sampleAllergy)
  })

  it("validates condition defaults, ICD-10, text bounds, patch and read DTO", () => {
    expect(conditionCreateSchema.parse({ text: "  Asthma  " })).toEqual({
      text: "Asthma",
      icd10Code: null,
      onsetDate: null,
      status: "active",
    })

    for (const status of CONDITION_STATUSES) {
      expect(conditionStatusSchema.parse(status)).toBe(status)
      expect(conditionPatchSchema.parse({ status })).toEqual({ status })
    }

    expect(
      conditionCreateSchema.safeParse({ text: "x".repeat(300) }).success,
    ).toBe(true)
    expect(
      conditionCreateSchema.safeParse({ text: "x".repeat(301) }).success,
    ).toBe(false)
    expect(conditionCreateSchema.safeParse({ text: "  " }).success).toBe(false)
    expect(
      conditionCreateSchema.safeParse({ text: "Flu", icd10Code: "J06" })
        .success,
    ).toBe(true)
    expect(
      conditionCreateSchema.safeParse({ text: "Flu", icd10Code: "J06.9A1B" })
        .success,
    ).toBe(true)
    expect(
      conditionCreateSchema.safeParse({ text: "Flu", icd10Code: "j06.9" })
        .success,
    ).toBe(false)
    expect(
      conditionCreateSchema.safeParse({ text: "Flu", icd10Code: "J06.9A1BC" })
        .success,
    ).toBe(false)
    expect(
      conditionPatchSchema.safeParse({ status: "active", extra: 1 }).success,
    ).toBe(false)
    expect(conditionSchema.parse(sampleCondition)).toEqual(sampleCondition)
  })

  it("enforces health allergyStatus invariants and write statuses", () => {
    expect(
      healthSchema.safeParse({
        allergyStatus: "none_known",
        allergies: [],
        conditions: [],
      }).success,
    ).toBe(true)
    expect(
      healthSchema.safeParse({
        allergyStatus: "unknown",
        allergies: [],
        conditions: [sampleCondition],
      }).success,
    ).toBe(true)
    expect(
      healthSchema.safeParse({
        allergyStatus: "recorded",
        allergies: [sampleAllergy],
        conditions: [],
      }).success,
    ).toBe(true)

    expect(
      healthSchema.safeParse({
        allergyStatus: "none_known",
        allergies: [sampleAllergy],
        conditions: [],
      }).success,
    ).toBe(false)
    expect(
      healthSchema.safeParse({
        allergyStatus: "unknown",
        allergies: [sampleAllergy],
        conditions: [],
      }).success,
    ).toBe(false)
    expect(
      healthSchema.safeParse({
        allergyStatus: "recorded",
        allergies: [],
        conditions: [],
      }).success,
    ).toBe(false)

    expect(allergyStatusSchema.parse({ status: "none_known" })).toEqual({
      status: "none_known",
    })
    expect(allergyStatusSchema.parse({ status: "unknown" })).toEqual({
      status: "unknown",
    })
    expect(allergyStatusSchema.safeParse({ status: "recorded" }).success).toBe(
      false,
    )
  })
})

describe("consent and attachment contracts", () => {
  it("normalizes reversed consent items and rejects invalid keys, version or fileId", () => {
    expect(CONSENT_ITEM_KEYS).toEqual([
      "care",
      "records",
      "contact",
      "attachments",
      "acknowledgment",
    ])

    const parsed = consentCreateSchema.parse({
      version: 1,
      items: [...canonicalConsentItems].reverse(),
    })
    expect(parsed).toEqual({
      version: 1,
      items: canonicalConsentItems,
      guardianName: null,
    })

    expect(
      consentCreateSchema.safeParse({
        version: 1,
        items: canonicalConsentItems,
        guardianName: "g".repeat(160),
      }).success,
    ).toBe(true)
    expect(
      consentCreateSchema.safeParse({
        version: 1,
        items: canonicalConsentItems,
        guardianName: "g".repeat(161),
      }).success,
    ).toBe(false)
    expect(
      consentCreateSchema.safeParse({
        version: 1,
        items: canonicalConsentItems,
        guardianName: " ",
      }).success,
    ).toBe(false)
    expect(
      consentCreateSchema.safeParse({
        version: 1,
        items: canonicalConsentItems.slice(0, 4),
      }).success,
    ).toBe(false)
    expect(
      consentCreateSchema.safeParse({
        version: 1,
        items: [
          ...canonicalConsentItems.slice(0, 4),
          { key: "care", accepted: true },
        ],
      }).success,
    ).toBe(false)
    expect(
      consentCreateSchema.safeParse({
        version: 1,
        items: [
          ...canonicalConsentItems.slice(0, 4),
          { key: "marketing", accepted: true },
        ],
      }).success,
    ).toBe(false)
    expect(
      consentCreateSchema.safeParse({
        version: 2,
        items: canonicalConsentItems,
      }).success,
    ).toBe(false)
    expect(
      consentCreateSchema.safeParse({
        version: 1,
        items: canonicalConsentItems,
        fileId: ID_1,
      }).success,
    ).toBe(false)

    const dto = {
      id: ID_1,
      patientId: ID_2,
      version: 1,
      items: canonicalConsentItems,
      signedBy: "مريض تجريبي أ",
      guardianName: null,
      signedAt: INSTANT,
      fileId: null,
    }
    expect(consentSchema.parse(dto)).toEqual(dto)
    expect(
      consentSchema.safeParse({ ...dto, signedBy: "s".repeat(160) }).success,
    ).toBe(true)
    expect(
      consentSchema.safeParse({ ...dto, signedBy: "s".repeat(161) }).success,
    ).toBe(false)
    expect(
      consentListSchema.parse({ data: [dto], page: 1, pageSize: 20, total: 1 })
        .data,
    ).toHaveLength(1)
  })

  it("validates attachment enums and byte size bounds", () => {
    for (const kind of ATTACHMENT_UPLOAD_KINDS) {
      expect(attachmentUploadKindSchema.parse(kind)).toBe(kind)
    }
    expect(attachmentUploadKindSchema.safeParse("consent").success).toBe(false)

    for (const kind of ATTACHMENT_KINDS) {
      expect(attachmentKindSchema.parse(kind)).toBe(kind)
    }
    for (const mime of ATTACHMENT_MIMES) {
      expect(attachmentMimeSchema.parse(mime)).toBe(mime)
    }

    const base = {
      id: ID_1,
      kind: "consent" as const,
      mime: "application/pdf" as const,
      createdAt: INSTANT,
    }
    expect(attachmentSchema.safeParse({ ...base, size: 1 }).success).toBe(true)
    expect(
      attachmentSchema.safeParse({ ...base, size: MAX_ATTACHMENT_SIZE_BYTES })
        .success,
    ).toBe(true)
    expect(attachmentSchema.safeParse({ ...base, size: 0 }).success).toBe(false)
    expect(
      attachmentSchema.safeParse({
        ...base,
        size: MAX_ATTACHMENT_SIZE_BYTES + 1,
      }).success,
    ).toBe(false)
    expect(
      attachmentListSchema.parse({
        data: [{ ...base, size: 1024 }],
        page: 1,
        pageSize: 20,
        total: 1,
      }).total,
    ).toBe(1)
  })
})

describe("waiting room, audit and medical access contracts", () => {
  it("validates waiting snapshots and rejects extra patientName field", () => {
    for (const status of WAITING_STATUSES) {
      expect(waitingStatusSchema.parse(status)).toBe(status)
    }

    const valid = {
      data: [
        {
          position: 1,
          bookingCode: "AB12CD34EF56",
          status: "arrived" as const,
        },
      ],
    }
    expect(waitingSnapshotSchema.parse(valid)).toEqual(valid)
    expect(
      waitingSnapshotSchema.safeParse({
        data: [
          {
            position: 1,
            bookingCode: "AB12CD34EF56",
            status: "arrived",
            patientName: "مريض تجريبي أ",
          },
        ],
      }).success,
    ).toBe(false)
    expect(
      waitingSnapshotSchema.safeParse({
        data: [{ position: 0, bookingCode: "AB12CD34EF56", status: "arrived" }],
      }).success,
    ).toBe(false)
    expect(
      waitingSnapshotSchema.safeParse({
        data: [{ position: 1, bookingCode: "ab12cd34ef56", status: "in_room" }],
      }).success,
    ).toBe(false)
  })

  it("validates audit entities, actions, summary fields and medical accesses", () => {
    expect(AUDIT_ENTITIES).toContain("medical_file_view")
    expect(AUDIT_ENTITIES).toHaveLength(27)
    for (const entity of AUDIT_ENTITIES) {
      expect(auditEntitySchema.parse(entity)).toBe(entity)
    }
    expect(auditEntitySchema.safeParse("medical_file_view").success).toBe(true)

    for (const action of AUDIT_ACTIONS) {
      expect(auditActionSchema.parse(action)).toBe(action)
    }

    const fullSummary = {
      fields: ["status"],
      version: 2,
      itemCount: 5,
      role: "doctor" as const,
      active: true,
      fromStatus: "arrived",
      toStatus: "in_room",
      method: "cash" as const,
      amountPiastres: 125050,
      discountPiastres: 500,
      differencePiastres: -10,
      kind: "consultation",
      needsReview: true as const,
    }
    for (const role of AUDIT_ROLES) {
      expect(auditSummarySchema.parse({ role })).toEqual({ role })
    }
    for (const method of PAYMENT_METHODS) {
      expect(auditSummarySchema.parse({ method })).toEqual({ method })
    }
    expect(auditSummarySchema.parse(fullSummary)).toEqual(fullSummary)
    expect(auditSummarySchema.safeParse({ note: "secret" }).success).toBe(false)
    expect(
      auditSummarySchema.safeParse({ differencePiastres: 1.5 }).success,
    ).toBe(false)
    expect(auditSummarySchema.safeParse({ kind: "   " }).success).toBe(false)

    const event = {
      id: ID_1,
      actorId: null,
      entity: "cashbox_session" as const,
      entityId: ID_2,
      action: "status_change" as const,
      createdAt: INSTANT,
      summary: { differencePiastres: -10 },
    }
    expect(auditEventSchema.parse(event)).toEqual(event)
    expect(
      auditEventListSchema.parse({
        data: [event],
        page: 1,
        pageSize: 20,
        total: 1,
      }).data,
    ).toHaveLength(1)

    for (const source of MEDICAL_ACCESS_SOURCES) {
      expect(medicalAccessSourceSchema.parse(source)).toBe(source)
    }
    const access = {
      id: ID_1,
      actorId: ID_2,
      source: "health" as const,
      createdAt: INSTANT,
    }
    expect(medicalAccessSchema.parse(access)).toEqual(access)
    expect(
      medicalAccessListSchema.parse({
        data: [access],
        page: 1,
        pageSize: 20,
        total: 1,
      }).total,
    ).toBe(1)
  })
})
