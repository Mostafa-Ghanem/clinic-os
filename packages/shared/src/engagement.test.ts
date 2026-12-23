import { describe, expect, it } from "vitest"
import { cairoWeekdayHour } from "./free-slots.ts"
import { clinicNumbersQuerySchema } from "./numbers.ts"
import {
  previsitReviewSchema,
  previsitSubmitRequestSchema,
} from "./previsit.ts"
import { renderWaitlistOffer, waitlistCreateSchema } from "./waitlist.ts"

const id = "018f2f0f-0000-7000-8000-000000000001"
const token = `${id}.${"a".repeat(43)}`

describe("pre-visit contracts", () => {
  const submit = (answers: unknown) =>
    previsitSubmitRequestSchema.safeParse({ token, answers }).success

  it("requires a complaint and refuses identity fields", () => {
    const medical = { complaint: "شكوى تجريبية" }
    expect(submit({ details: {}, medical })).toBe(true)
    expect(submit({ details: {}, medical: {} })).toBe(false)
    expect(submit({ details: { phoneE164: "+201000000000" }, medical })).toBe(
      false,
    )
    expect(submit({ details: { nationalId: "1" }, medical })).toBe(false)
  })

  it("only lets review copy known fields", () => {
    const parse = (value: unknown) =>
      previsitReviewSchema.safeParse(value).success
    expect(parse({ decision: "accept", fields: ["address"] })).toBe(true)
    expect(parse({ decision: "accept", fields: ["phoneE164"] })).toBe(false)
    expect(parse({ decision: "reject" })).toBe(true)
  })
})

describe("date ranges", () => {
  const waiting = (dateFrom: string, dateTo: string) =>
    waitlistCreateSchema.safeParse({
      patientId: id,
      providerId: id,
      branchId: id,
      serviceId: id,
      dateFrom,
      dateTo,
    }).success

  it("bounds the waiting range to 90 days", () => {
    expect(waiting("2030-01-01", "2030-01-01")).toBe(true)
    expect(waiting("2030-01-02", "2030-01-01")).toBe(false)
    expect(waiting("2030-01-01", "2030-06-01")).toBe(false)
  })

  it("bounds the report range to 366 days", () => {
    const report = (from: string, to: string) =>
      clinicNumbersQuerySchema.safeParse({ from, to }).success
    expect(report("2024-01-01", "2024-12-31")).toBe(true)
    expect(report("2024-01-01", "2025-01-01")).toBe(false)
    expect(report("2024-01-02", "2024-01-01")).toBe(false)
  })
})

describe("offer text and Cairo hours", () => {
  it("renders the offer in Arabic with the link", () => {
    const text = renderWaitlistOffer({
      clinicName: "عيادة تجريبية",
      cairoDate: "2030-01-02",
      cairoTime: "10:00",
      link: "https://example.test/waitlist#synthetic",
    })
    expect(text).toContain("عيادة تجريبية")
    expect(text).toContain("https://example.test/waitlist#synthetic")
  })

  it("rolls into the next Cairo weekday", () => {
    // 2030-01-06 is a Sunday; 23:00Z is Monday 01:00 in Cairo.
    expect(cairoWeekdayHour("2030-01-06T23:00:00.000Z")).toEqual({
      weekday: 1,
      hour: 1,
    })
  })
})
