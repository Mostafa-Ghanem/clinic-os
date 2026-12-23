import { publicClinicSchema } from "@clinic-os/shared/booking"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import * as picker from "./picker.tsx"

const SLUG = "clinic-demo"
const BRANCH = "0195f2a0-6c1d-7a00-8000-0000000000b1"
const P1 = "0195f2a0-6c1d-7a00-8000-0000000000a1"
const S1 = "0195f2a0-6c1d-7a00-8000-0000000000d1"
const S2 = "0195f2a0-6c1d-7a00-8000-0000000000d2"
const START = "2026-01-07T07:00:00.000Z"
const CLINIC = publicClinicSchema.parse({
  name: "Clinic",
  slug: SLUG,
  logoUrl: null,
  publicBio: null,
  bookingMode: "instant",
  depositPiastres: 2500,
  branches: [{ id: BRANCH, name: "Branch" }],
  providers: [{ id: P1, name: "Doctor" }],
  services: [S1, S2].map((id) => ({
    id,
    nameAr: "خدمة",
    nameEn: id === S1 ? "Consultation" : "Follow-up",
    durationMin: id === S1 ? 30 : 15,
    pricePiastres: 10000,
    providerIds: id === S1 ? [P1] : [],
  })),
})

describe("public booking picker", () => {
  it("renders labelled Arabic RTL and English LTR controls", () => {
    const client = new QueryClient()
    client.setQueryData(picker.pickerCatalogKey(SLUG), CLINIC)
    const render = (locale: "ar" | "en") =>
      renderToStaticMarkup(
        <QueryClientProvider client={client}>
          <picker.BookingPicker locale={locale} slug={SLUG} />
        </QueryClientProvider>,
      )
    const ar = render("ar")
    const en = render("en")
    expect(ar).toContain('lang="ar" dir="rtl"')
    expect(ar).toContain("max-w-xl")
    expect(ar).toContain('type="date"')
    expect((ar.match(/<label /g) ?? []).length).toBe(4)
    expect(en).toContain('lang="en" dir="ltr"')
    expect(en).toContain("Consultation")
  })

  it("prunes an ineligible provider, scopes late results, and formats Cairo slots", () => {
    const selection = {
      ...picker.emptyPickerSelection(SLUG, new Date(START)),
      serviceId: S2,
      providerId: P1,
      startsAt: START,
    }
    expect(picker.eligibleProviders(CLINIC, selection.serviceId)).toEqual([])
    expect(picker.pickerSlotsKey(SLUG, selection)).not.toEqual(
      picker.pickerSlotsKey("other", selection),
    )
    expect(picker.noSlots(true, false, false, 0)).toBe(true)
    expect(picker.slotLabel(START, "2026-01-07T07:30:00.000Z", "en")).toBe(
      "09:00–09:30",
    )
  })
})
