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
  const client = new QueryClient()
  client.setQueryData(picker.pickerCatalogKey(SLUG), CLINIC)
  const render = (
    locale: "ar" | "en",
    resume?: Parameters<typeof picker.BookingPicker>[0]["resume"],
  ) =>
    renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <picker.BookingPicker locale={locale} slug={SLUG} resume={resume} />
      </QueryClientProvider>,
    )

  it("asks one question at a time, with services as buttons", () => {
    const ar = render("ar")
    const en = render("en")
    expect(ar).toContain('lang="ar" dir="rtl"')
    expect(ar).toContain("max-w-xl")
    // The only branch is answered for the patient, so the service is asked.
    expect(ar).toContain("ما الخدمة المطلوبة؟")
    expect(ar).not.toContain("أي فرع تريد؟")
    expect(ar).not.toContain("<select")
    expect(ar).not.toContain('type="date"')
    expect(en).toContain('lang="en" dir="ltr"')
    expect(en).toContain("Consultation")
    expect(en).toContain("Deposit")
    expect((en.match(/<h2/g) ?? []).length).toBe(1)
  })

  it("asks for the day and time once the rest is answered", () => {
    const markup = render("en", {
      clinicName: "Clinic",
      branchId: BRANCH,
      branchName: "Branch",
      providerId: P1,
      providerName: "Doctor",
      serviceId: S1,
      serviceName: "Consultation",
      durationMin: 30,
      pricePiastres: 10000,
      depositPiastres: 2500,
      startsAt: START,
    })
    expect(markup).toContain("When suits you?")
    expect(markup).toContain('type="date"')
    expect(markup).toContain('value="2026-01-07"')
    expect(markup).toContain("Change<span")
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
    expect(picker.slotLabel(START, "en")).toBe("9:00 AM")
    expect(picker.slotLabel("2026-01-07T12:30:00.000Z", "ar")).toBe("2:30 م")
    // One branch and no service with two doctors: neither is asked.
    expect(picker.bookingSteps(CLINIC)).toEqual(["service", "time", "details"])
  })
})
