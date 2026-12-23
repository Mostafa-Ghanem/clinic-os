import type { BookingSettings } from "@clinic-os/shared/booking-settings"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"
import { ApiError } from "../../lib/client.ts"
import * as page from "./page.tsx"

const id = "0195f2a0-6c1d-7a00-8000-0000000000c1"
const kinds = ["booking_confirmation", "reminder_24h", "reminder_2h"] as const
const settings: BookingSettings = {
  slug: "clinic-noor",
  depositCapability: false,
  published: false,
  publicBio: null,
  bookingMode: "instant",
  depositPiastres: 0,
  remindersEnabled: false,
  reminderChannel: "chat",
  smsFallback: false,
  templates: kinds.map((kind) => ({
    kind,
    locale: "ar",
    body: "Confirmed",
    variables: [],
  })),
}

function render(locale: "ar" | "en", value = settings) {
  const client = new QueryClient()
  client.setQueryData(page.bookingSettingsQueryKey(id), value)
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <page.BookingSettingsPage locale={locale} clinicId={id} />
    </QueryClientProvider>,
  )
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  })

describe("owner booking settings", () => {
  it("renders private defaults, accessible locales, toggles and LTR deposit", () => {
    const ar = render("ar")
    const en = render("en")
    const money = render("ar", {
      ...settings,
      depositCapability: true,
      depositPiastres: 125050,
    })
    const form = new FormData()
    form.set("published", "on")
    form.set("remindersEnabled", "on")
    form.set("bookingMode", "instant")
    form.set("reminderChannel", "chat")
    const changed = page.buildBookingSettingsPayload(
      settings,
      form,
      settings.templates,
    )
    expect([settings.published, settings.remindersEnabled]).toEqual([
      false,
      false,
    ])
    expect(ar).toContain('dir="rtl"')
    expect(ar).toContain('name="publicBio"')
    expect(ar).not.toContain("Make online booking available to patients")
    expect(en).toContain("Make online booking available to patients")
    expect(en).not.toContain('name="depositPiastres"')
    expect(money).toContain('dir="ltr"')
    expect(money).toContain("1250.50")
    expect(changed).toMatchObject({
      published: true,
      remindersEnabled: true,
      depositPiastres: 0,
    })
  })

  it("keeps failed drafts and refreshes settings only after success", async () => {
    const client = new QueryClient()
    client.setQueryData(page.bookingSettingsQueryKey(id), settings)
    const draft = page.createBookingSettingsDraft(settings)
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockRejectedValueOnce(new Error())
        .mockResolvedValueOnce(json({ data: settings })),
    )
    await expect(
      page.saveBookingSettings(client, id, draft),
    ).rejects.toBeInstanceOf(ApiError)
    expect(
      client.getQueryState(page.bookingSettingsQueryKey(id))?.isInvalidated,
    ).toBe(false)
    expect(draft).toEqual(page.createBookingSettingsDraft(settings))
    await page.saveBookingSettings(client, id, draft)
    expect(
      client.getQueryState(page.bookingSettingsQueryKey(id))?.isInvalidated,
    ).toBe(true)
  })
})
