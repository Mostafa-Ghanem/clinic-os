import { publicClinicSchema } from "@clinic-os/shared/booking"
import { QueryClient } from "@tanstack/react-query"
import { describe, expect, it } from "vitest"
import { pickerCatalogKey } from "../features/booking/picker.tsx"
import { renderApp } from "../test-app.tsx"

const clinic = publicClinicSchema.parse({
  name: "Synthetic Public Clinic",
  slug: "synthetic-clinic",
  logoUrl: null,
  publicBio: null,
  bookingMode: "instant",
  depositPiastres: 0,
  branches: [],
  providers: [],
  services: [],
})

describe("public pages in the real app", () => {
  it("names the clinic in the header and the task in the one heading", async () => {
    const client = new QueryClient()
    client.setQueryData(pickerCatalogKey(clinic.slug), clinic)
    const markup = await renderApp("/book/synthetic-clinic", client)
    expect(markup.match(/<h1/g)).toHaveLength(1)
    expect(markup).toContain("Synthetic Public Clinic</span>")
    expect(markup).toContain("احجز موعدًا</h1>")
    expect(markup).not.toContain("old-layout")
    expect(markup).not.toContain("staff-tabs")
  })
})
