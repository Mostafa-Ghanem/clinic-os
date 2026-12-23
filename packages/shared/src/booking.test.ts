import { describe, expect, it } from "vitest"
import {
  bookingChallengeRequestSchema,
  bookingChallengeResponseSchema,
  publicBookingReceiptSchema,
  publicBookingRequestSchema,
  publicClinicSchema,
  publicClinicSlugSchema,
  publicManageRequestSchema,
  publicManageResponseSchema,
  publicSlotsQuerySchema,
  publicSlotsResponseSchema,
} from "./booking.ts"

const BRANCH_ID = "018f0f0f-0000-7000-8000-000000000101"
const PROVIDER_ID = "018f0f0f-0000-7000-8000-000000000102"
const SERVICE_ID = "018f0f0f-0000-7000-8000-000000000103"
const PHONE = "+201012345678"
const TOKEN = `${"A".repeat(42)}A`
const STARTS_AT = "2026-01-07T07:00:00.000Z"
const ENDS_AT = "2026-01-07T07:30:00.000Z"
const slotQuery = {
  date: "2026-01-07",
  branchId: BRANCH_ID,
  providerId: PROVIDER_ID,
  serviceId: SERVICE_ID,
}
const clinic = {
  name: "عيادة تجريبية",
  slug: "clinic-demo",
  logoUrl: null,
  publicBio: "عيادة افتراضية للاختبارات فقط",
  bookingMode: "instant",
  depositPiastres: 0,
  branches: [{ id: BRANCH_ID, name: "الفرع الرئيسي" }],
  providers: [{ id: PROVIDER_ID, name: "طبيبة تجريبية" }],
  services: [
    {
      id: SERVICE_ID,
      nameAr: "استشارة تجريبية",
      nameEn: "Synthetic consultation",
      durationMin: 30,
      pricePiastres: 25000,
      providerIds: [PROVIDER_ID],
    },
  ],
}
const HANDLE = "H".repeat(43)
const booking = {
  fullName: "مريضة تجريبية",
  phoneE164: PHONE,
  challengeHandle: HANDLE,
  code: "123456",
  branchId: BRANCH_ID,
  providerId: PROVIDER_ID,
  serviceId: SERVICE_ID,
  startsAt: STARTS_AT,
  reminderOptIn: false,
}
const receipt = {
  bookingCode: "ABCD0123EF45",
  startsAt: STARTS_AT,
  endsAt: ENDS_AT,
  status: "confirmed",
  depositStatus: "none",
  manageToken: TOKEN,
}

describe("public booking contracts", () => {
  it("accepts Arabic projections without patient fields", () => {
    const result = publicClinicSchema.parse(clinic)
    expect(result.name).toBe("عيادة تجريبية")
    expect(result.branches[0]?.name).toBe("الفرع الرئيسي")
    expect(result).not.toHaveProperty("patientId")
    expect(result).not.toHaveProperty("patientName")
    expect(
      publicSlotsResponseSchema.parse({
        available: [{ startsAt: STARTS_AT, endsAt: ENDS_AT }],
      }).available,
    ).toHaveLength(1)
  })

  it("uses strict M1 slot dates and IDs", () => {
    expect(publicSlotsQuerySchema.safeParse(slotQuery).success).toBe(true)
    expect(
      publicSlotsQuerySchema.safeParse({ ...slotQuery, date: "2026-02-29" })
        .success,
    ).toBe(false)
    expect(
      publicSlotsQuerySchema.safeParse({ ...slotQuery, roomId: BRANCH_ID })
        .success,
    ).toBe(false)
  })

  it("requires canonical Egyptian phones, opaque challenge handles, and ASCII OTPs", () => {
    expect([
      bookingChallengeRequestSchema.safeParse({ phoneE164: PHONE }).success,
      bookingChallengeRequestSchema.safeParse({ phoneE164: "+20101234567" })
        .success,
      bookingChallengeResponseSchema.safeParse({
        challengeHandle: HANDLE,
        expiresAt: STARTS_AT,
      }).success,
      bookingChallengeResponseSchema.safeParse({
        challengeHandle: "too-short",
        expiresAt: STARTS_AT,
      }).success,
      publicBookingRequestSchema.safeParse(booking).success,
      publicBookingRequestSchema.safeParse({ ...booking, code: "١٢٣٤٥٦" })
        .success,
      publicBookingRequestSchema.safeParse({
        ...booking,
        fullName: "م".repeat(161),
      }).success,
    ]).toEqual([true, false, true, false, true, false, false])
  })

  it("rejects extra clinic, patient, price, and status fields", () => {
    expect([
      publicClinicSchema.safeParse({ ...clinic, clinicId: BRANCH_ID }).success,
      publicClinicSchema.safeParse({ ...clinic, pricePiastres: 100 }).success,
      publicBookingRequestSchema.safeParse({ ...booking, patientId: BRANCH_ID })
        .success,
      publicBookingReceiptSchema.safeParse({ ...receipt, patientId: BRANCH_ID })
        .success,
      publicManageRequestSchema.safeParse({
        token: TOKEN,
        action: "cancel",
        status: "confirmed",
      }).success,
      publicBookingReceiptSchema.safeParse(receipt).success,
      publicManageRequestSchema.safeParse({
        token: TOKEN,
        action: "acknowledge",
      }).success,
      publicManageRequestSchema.safeParse({
        token: TOKEN,
        action: "reschedule",
        startsAt: ENDS_AT,
      }).success,
      publicManageResponseSchema.safeParse(receipt).success,
    ]).toEqual([false, false, false, false, false, true, true, true, true])
  })

  it("validates slugs, 32-byte base64url tokens, and UTC instants", () => {
    expect([
      publicClinicSlugSchema.safeParse("clinic-demo").success,
      publicClinicSlugSchema.safeParse("Clinic-Demo").success,
      publicClinicSlugSchema.safeParse("ab").success,
      publicBookingReceiptSchema.safeParse({
        ...receipt,
        manageToken: "A".repeat(42),
      }).success,
      publicBookingReceiptSchema.safeParse({
        ...receipt,
        manageToken: `${"A".repeat(42)}B`,
      }).success,
      publicBookingReceiptSchema.safeParse({
        ...receipt,
        startsAt: "2026-01-07T09:00:00+02:00",
      }).success,
    ]).toEqual([true, false, false, false, false, false])
  })
})
