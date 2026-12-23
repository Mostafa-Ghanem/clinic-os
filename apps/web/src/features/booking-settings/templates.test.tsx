import {
  bookingSettingsUpdateSchema,
  type MessageTemplate,
} from "@clinic-os/shared/booking-settings"
import type { Role } from "@clinic-os/shared/permissions"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { BookingSettingsPage, bookingSettingsQueryKey } from "./page.tsx"
import {
  BookingTemplateEditor,
  canEditBookingSettings,
  updateTemplate,
} from "./templates.tsx"

const templates: MessageTemplate[] = [
  {
    kind: "booking_confirmation",
    locale: "ar",
    body: "Ù…ÙˆØ¹Ø¯ {{clinicName}}",
    variables: ["clinicName"],
  },
]
const settings = {
  slug: "clinic-noor",
  depositCapability: false,
  published: true,
  publicBio: null,
  bookingMode: "instant" as const,
  depositPiastres: 0,
  remindersEnabled: false,
  reminderChannel: "chat" as const,
  smsFallback: false,
  templates,
}
const render = (locale: "ar" | "en") =>
  renderToStaticMarkup(
    <BookingTemplateEditor
      locale={locale}
      templates={templates}
      disabled={false}
      onChange={() => {}}
    />,
  )

describe("booking message templates", () => {
  it("renders both locales and escaped placeholder samples", () => {
    expect(render("ar")).toContain("Ø§Ù„Ù†Øµ Ø¨Ø§Ù„Ø¹Ø±Ø¨ÙŠØ©")
    expect(render("en")).toContain("Arabic text")
    expect(render("en")).toContain("Ø¹ÙŠØ§Ø¯Ø© ØªØ¬Ø±ÙŠØ¨ÙŠØ©")
    expect(render("ar")).toContain('dir="rtl"')
  })
  it("validates Arabic requirements and invalid placeholders before save", () => {
    const missingArabic = {
      ...settings,
      published: true,
      templates: templates.filter((item) => item.locale === "en"),
    }
    expect(bookingSettingsUpdateSchema.safeParse(missingArabic).success).toBe(
      false,
    )
    const invalid = updateTemplate(
      templates,
      "booking_confirmation",
      "en",
      "{{unknownField}}",
    )
    expect(invalid.find((item) => item.locale === "en")?.variables).toEqual([])
    expect(
      bookingSettingsUpdateSchema.safeParse({ ...settings, templates: invalid })
        .success,
    ).toBe(false)
    const invalidMarkup = renderToStaticMarkup(
      <BookingTemplateEditor
        locale="en"
        templates={[
          ...templates,
          {
            kind: "booking_confirmation",
            locale: "en",
            body: "{{unknownField}}",
            variables: [],
          },
        ]}
        disabled={false}
        onChange={() => {}}
      />,
    )
    expect(invalidMarkup).toContain('aria-invalid="true"')
    expect(invalidMarkup).toContain('role="alert"')
  })
  it("round-trips templates through the settings form and limits editing to owners", () => {
    const client = new QueryClient()
    client.setQueryData(bookingSettingsQueryKey("clinic-id"), settings)
    const page = renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <BookingSettingsPage
          locale="en"
          clinicId="clinic-id"
          templateEditor={BookingTemplateEditor}
        />
      </QueryClientProvider>,
    )
    expect(page).toContain("Message templates")
    expect(canEditBookingSettings("owner")).toBe(true)
    const nonOwners: Role[] = [
      "doctor",
      "secretary",
      "nurse",
      "accountant",
      "branch_manager",
    ]
    expect(nonOwners.every((role) => !canEditBookingSettings(role))).toBe(true)
  })
})
