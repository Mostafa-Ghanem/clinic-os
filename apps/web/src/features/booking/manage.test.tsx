import type { PublicBookingReceipt } from "@clinic-os/shared/booking"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, describe, expect, it, vi } from "vitest"
import { ApiError } from "../../lib/client.ts"
import type { BookingSummary } from "./confirm.tsx"
import {
  BookingManage,
  canManageBooking,
  manageErrorKey,
  submitManageAction,
} from "./manage.tsx"

const id = "0195f2a0-6c1d-7a00-8000-0000000000b1"
const token = `${"A".repeat(42)}A`
const future = "2026-02-03T08:00:00.000Z"
const before = Date.parse("2026-02-01T00:00:00.000Z")
const summary: BookingSummary = {
  clinicName: "Synthetic Clinic",
  branchId: id,
  branchName: "Synthetic Branch",
  providerId: id,
  providerName: "Synthetic Doctor",
  serviceId: id,
  serviceName: "Synthetic Service",
  durationMin: 30,
  pricePiastres: 10000,
  depositPiastres: 0,
  startsAt: future,
}
const receipt: PublicBookingReceipt = {
  bookingCode: "ABCDEF123456",
  startsAt: future,
  endsAt: "2026-02-03T08:30:00.000Z",
  status: "confirmed",
  depositStatus: "none",
  manageToken: token,
}

afterEach(() => vi.unstubAllGlobals())

describe("public booking manage UI", () => {
  it("renders RTL Arabic and LTR English manage controls with LTR islands", () => {
    const client = new QueryClient()
    const render = (
      locale: "ar" | "en",
      current: PublicBookingReceipt = receipt,
      now = before,
    ) =>
      renderToStaticMarkup(
        <QueryClientProvider client={client}>
          <BookingManage
            locale={locale}
            slug="synthetic-clinic"
            receipt={current}
            summary={summary}
            now={now}
            onReceipt={() => undefined}
            onNewBooking={() => undefined}
          />
        </QueryClientProvider>,
      )

    const ar = render("ar")
    expect(ar).toContain('lang="ar" dir="rtl"')
    expect(ar).toContain('<bdi dir="ltr">ABCDEF123456</bdi>')
    expect(ar).toContain("STOP")
    expect(ar).toContain("إعادة الجدولة")

    const en = render("en")
    expect(en).toContain('lang="en" dir="ltr"')
    expect(en).toContain("I have seen this appointment")
    expect(en).toContain("Cancel appointment")

    const paid = render("en", { ...receipt, depositStatus: "paid" })
    expect(paid).toContain("Deposit paid")
    expect(paid).not.toContain("Cancel appointment")
    expect(paid).not.toContain(">Reschedule<")

    const expired = render("en", receipt, Date.parse(future))
    expect(expired).toContain("can no longer be managed online")
    expect(expired).toContain("Book another appointment")
  })

  it("checks manageability, maps errors, and sends token in POST body only", async () => {
    expect(canManageBooking(receipt, before)).toBe(true)
    expect(canManageBooking(receipt, Date.parse(future))).toBe(false)
    expect(canManageBooking({ ...receipt, status: "cancelled" }, before)).toBe(
      false,
    )
    expect(canManageBooking({ ...receipt, manageToken: null }, before)).toBe(
      false,
    )
    expect(
      manageErrorKey(new ApiError(429, "RATE_LIMITED", "errors.rateLimited")),
    ).toBe("rateLimited")
    expect(
      manageErrorKey(new ApiError(409, "CONFLICT", "errors.conflict")),
    ).toBe("conflict")

    const fetcher = vi.fn().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          data: { ...receipt, status: "cancelled", manageToken: null },
        }),
        {
          status: 200,
        },
      ),
    )
    vi.stubGlobal("fetch", fetcher)
    const result = await submitManageAction("synthetic-clinic", {
      token,
      action: "cancel",
    })
    expect(result.status).toBe("cancelled")
    expect(fetcher.mock.calls[0]?.[0]).toBe(
      "/v1/public/clinics/synthetic-clinic/manage",
    )
    expect(fetcher.mock.calls[0]?.[0]).not.toContain(token)
    expect(fetcher.mock.calls[0]?.[1]?.body).toContain(`"token":"${token}"`)
  })
})
