import { describe, expect, it } from "vitest"
import {
  bookingSettingsSchema,
  bookingSettingsUpdateSchema,
  messageTemplateSchema,
  renderMessageTemplate,
  selectMessageTemplate,
} from "./booking-settings.ts"

const confirmation = {
  kind: "booking_confirmation" as const,
  locale: "ar" as const,
  body: "موعد {{clinicName}} في {{cairoDate}} {{cairoTime}}: {{bookingCode}}",
  variables: ["clinicName", "cairoDate", "cairoTime", "bookingCode"] as const,
}
const reminder24 = {
  kind: "reminder_24h" as const,
  locale: "ar" as const,
  body: "تذكير قبل ٢٤ ساعة",
  variables: [] as string[],
}
const reminder2 = {
  kind: "reminder_2h" as const,
  locale: "ar" as const,
  body: "تذكير قبل ساعتين",
  variables: [] as string[],
}
const settings = {
  published: true,
  publicBio: null,
  bookingMode: "instant",
  depositPiastres: 0,
  remindersEnabled: false,
  reminderChannel: "chat",
  smsFallback: false,
  templates: [confirmation],
}

describe("booking settings", () => {
  it("accepts strict owner settings and read-only response fields", () => {
    expect(bookingSettingsUpdateSchema.safeParse(settings).success).toBe(true)
    expect(
      bookingSettingsUpdateSchema.safeParse({
        ...settings,
        slug: "demo-clinic",
      }).success,
    ).toBe(false)
    expect(
      bookingSettingsSchema.safeParse({
        ...settings,
        slug: "demo-clinic",
        depositCapability: false,
      }).success,
    ).toBe(true)
    expect(
      bookingSettingsSchema.safeParse({ ...settings, slug: "demo-clinic" })
        .success,
    ).toBe(false)
  })

  it("requires Arabic templates on publication and reminder enablement", () => {
    expect(
      bookingSettingsUpdateSchema.safeParse({ ...settings, templates: [] })
        .success,
    ).toBe(false)
    expect(
      bookingSettingsUpdateSchema.safeParse({
        ...settings,
        published: false,
        templates: [],
      }).success,
    ).toBe(true)
    expect(
      bookingSettingsUpdateSchema.safeParse({
        ...settings,
        remindersEnabled: true,
        templates: [confirmation, reminder24, reminder2],
      }).success,
    ).toBe(true)
    expect(
      bookingSettingsUpdateSchema.safeParse({
        ...settings,
        remindersEnabled: true,
        templates: [confirmation, reminder24],
      }).success,
    ).toBe(false)
    expect(
      bookingSettingsUpdateSchema.safeParse({
        ...settings,
        templates: [confirmation, confirmation],
      }).success,
    ).toBe(false)
  })

  it("rejects invalid owner fields and unsupported templates", () => {
    for (const depositPiastres of [-1, 0.5]) {
      expect(
        bookingSettingsUpdateSchema.safeParse({ ...settings, depositPiastres })
          .success,
      ).toBe(false)
    }
    expect(
      bookingSettingsUpdateSchema.safeParse({
        ...settings,
        publicBio: "a".repeat(501),
      }).success,
    ).toBe(false)
    expect(
      bookingSettingsUpdateSchema.safeParse({
        ...settings,
        reminderChannel: "email",
      }).success,
    ).toBe(false)
    expect(
      messageTemplateSchema.safeParse({ ...confirmation, kind: "follow_up" })
        .success,
    ).toBe(false)
    expect(
      messageTemplateSchema.safeParse({ ...confirmation, locale: "fr" })
        .success,
    ).toBe(false)
  })

  it("rejects malformed, unknown, duplicated, or undeclared placeholders", () => {
    for (const body of [
      "",
      "   ",
      "x".repeat(501),
      "{{clinicName",
      "{clinicName}",
      "{{clinicName}}}",
      "{{url}}",
      "{{clinicName}} {{clinicName}}",
    ]) {
      expect(
        messageTemplateSchema.safeParse({ ...confirmation, body }).success,
      ).toBe(false)
    }
    expect(
      messageTemplateSchema.safeParse({
        ...confirmation,
        variables: ["clinicName", "clinicName"],
      }).success,
    ).toBe(false)
    expect(
      messageTemplateSchema.safeParse({
        ...confirmation,
        variables: ["clinicName", "cairoDate", "cairoTime"],
      }).success,
    ).toBe(false)
    expect(
      messageTemplateSchema.safeParse({
        ...confirmation,
        variables: ["clinicName", "cairoDate", "cairoTime", "patientName"],
      }).success,
    ).toBe(false)
    expect(
      messageTemplateSchema.safeParse({
        ...confirmation,
        body: "{{clinicName}}",
        variables: ["clinicName", "bookingCode"],
      }).success,
    ).toBe(false)
  })

  it("falls back to Arabic and substitutes exact English text as plain text", () => {
    const english = messageTemplateSchema.parse({
      ...confirmation,
      locale: "en",
      body: "At {{clinicName}} on {{cairoDate}} at {{cairoTime}}: {{bookingCode}}",
    })
    const arabic = messageTemplateSchema.parse(confirmation)
    expect(
      selectMessageTemplate([arabic], "booking_confirmation", "en"),
    ).toEqual(arabic)
    expect(
      selectMessageTemplate([arabic, english], "booking_confirmation", "en"),
    ).toEqual(english)
    expect(
      selectMessageTemplate([arabic], "reminder_24h", "en"),
    ).toBeUndefined()
    expect(
      renderMessageTemplate(english, {
        clinicName: "Synthetic Clinic",
        cairoDate: "2026-01-07",
        cairoTime: "09:00",
        bookingCode: "ABCD0123EF45",
      }),
    ).toBe("At Synthetic Clinic on 2026-01-07 at 09:00: ABCD0123EF45")
  })
})
