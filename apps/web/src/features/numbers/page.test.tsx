import { clinicNumbersSchema } from "@clinic-os/shared/numbers"
import { describe, expect, it } from "vitest"
import {
  APP_CLINIC,
  hrefsOf,
  renderApp,
  signedInClient,
} from "../../test-app.tsx"
import { numbersQueryKey, periodRange } from "./page.tsx"

const href = `/app/clinics/${APP_CLINIC}/numbers`

describe("clinic numbers", () => {
  it("counts Cairo calendar days, both ends included", () => {
    // 22:30 UTC on 31 December is already 1 January in Cairo.
    const now = new Date("2026-12-31T22:30:00.000Z")
    expect(periodRange("thisMonth", now)).toEqual({
      from: "2027-01-01",
      to: "2027-01-01",
    })
    expect(periodRange("lastMonth", now)).toEqual({
      from: "2026-12-01",
      to: "2026-12-31",
    })
  })

  it("is offered to the owner only, and refuses everyone else", async () => {
    expect(hrefsOf(await renderApp("/app"))).toContain(href)
    for (const role of ["doctor", "secretary", "accountant"] as const) {
      const client = signedInClient(role)
      expect(hrefsOf(await renderApp("/app", client))).not.toContain(href)
      const page = await renderApp(href, client)
      expect(page).toContain('role="alert"')
      expect(page).not.toContain("صافي الإيراد")
    }
  })

  it("shows the figures the server sends, with a readable busy-hour table", async () => {
    const client = signedInClient("owner")
    const range = periodRange("thisMonth", new Date())
    client.setQueryData(
      numbersQueryKey(APP_CLINIC, range, ""),
      clinicNumbersSchema.parse({
        ...range,
        branchId: null,
        revenue: {
          collectedPiastres: 10000,
          refundedPiastres: 25000,
          netPiastres: -15000,
        },
        attendance: {
          attended: 0,
          noShow: 0,
          cancelled: 1,
          unresolved: 3,
          rateBasisPoints: null,
        },
        newPatients: 4,
        busyHours: [{ weekday: 1, hour: 10, appointments: 2 }],
      }),
    )
    const page = await renderApp(href, client)
    expect(page.match(/<h1/g)).toHaveLength(1)
    expect(page).toContain("لا توجد بيانات كافية")
    expect(page).toContain("-150.00")
    expect(page).toContain("لم يُسجَّل")
    expect(page).toContain("الاثنين الساعة 10:00 (2)")
    expect(page.indexOf(">السبت<")).toBeLessThan(page.indexOf(">الاثنين<"))
    expect(page).toContain('scope="row"')
  })
})
