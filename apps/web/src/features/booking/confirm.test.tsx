import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, describe, expect, it, vi } from "vitest"
import { ApiError } from "../../lib/client.ts"
import {
  BookingConfirmation,
  type BookingSummary,
  bookingRequestFor,
  challengeExpired,
  confirmationError,
  requestChallenge,
  submitOnlineBooking,
} from "./confirm.tsx"

const HANDLE = "H".repeat(43)
const id = "0195f2a0-6c1d-7a00-8000-0000000000b1"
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
  startsAt: "2026-01-07T07:00:00.000Z",
}
afterEach(() => vi.unstubAllGlobals())

describe("public booking confirmation", () => {
  it("sends a fresh bot token with each code request, and only when there is one", async () => {
    const fetcher = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            data: {
              challengeHandle: HANDLE,
              expiresAt: "2026-01-07T07:05:00.000Z",
            },
          }),
          { status: 200 },
        ),
    )
    vi.stubGlobal("fetch", fetcher)
    let issued = 0
    const source = async () => `synthetic-token-${++issued}`
    const phone = "+201000000000"
    await requestChallenge("synthetic-clinic", phone, source)
    await requestChallenge("synthetic-clinic", phone, source)
    await requestChallenge("synthetic-clinic", phone)
    const calls = fetcher.mock.calls as unknown as [string, RequestInit][]
    expect(calls.map(([, init]) => JSON.parse(String(init.body)))).toEqual([
      { phoneE164: phone, botToken: "synthetic-token-1" },
      { phoneE164: phone, botToken: "synthetic-token-2" },
      { phoneE164: phone },
    ])
    expect(calls.some(([url]) => url.includes("token"))).toBe(false)
  })

  it("tells the visitor when the bot check fails", () => {
    expect(
      confirmationError(new ApiError(403, "FORBIDDEN", "errors.forbidden")),
    ).toBe("botCheckFailed")
  })

  it("tells the visitor when the code is wrong, and only then", () => {
    const refused = (details?: { path: string; code: string }[]) =>
      confirmationError(
        new ApiError(400, "VALIDATION_ERROR", "errors.validation", details),
      )
    expect(refused([{ path: "body.code", code: "invalid_code" }])).toBe(
      "wrongCode",
    )
    expect(refused()).toBe("bookingError")
  })

  it("renders labelled RTL and LTR forms with unchecked consent and Cairo time", () => {
    const render = (locale: "ar" | "en") =>
      renderToStaticMarkup(
        <BookingConfirmation
          locale={locale}
          slug="synthetic-clinic"
          summary={summary}
        />,
      )
    const ar = render("ar")
    expect(ar).toContain('lang="ar" dir="rtl"')
    expect(ar).toContain('type="tel" dir="ltr"')
    expect(ar).toContain('type="checkbox"')
    expect(ar).not.toContain('checked=""')
    expect(ar).toContain('dir="ltr"')
    const en = render("en")
    expect(en).toContain('lang="en" dir="ltr"')
    expect(en).toContain("Synthetic Clinic")
    expect(en).toContain("09:00")
  })

  it("allows booking without reminder consent and detects expiry", () => {
    const request = bookingRequestFor(
      summary,
      {
        fullName: "Synthetic Patient",
        phoneE164: "+201000000000",
        code: "123456",
        reminderOptIn: false,
      },
      { challengeHandle: HANDLE, expiresAt: "2026-01-07T07:05:00.000Z" },
    )
    expect(request.reminderOptIn).toBe(false)
    expect(request.startsAt).toBe(summary.startsAt)
    expect(
      challengeExpired(
        "2026-01-07T07:05:00.000Z",
        Date.parse("2026-01-07T07:05:00.000Z"),
      ),
    ).toBe(true)
    expect(
      confirmationError(
        new ApiError(429, "RATE_LIMITED", "errors.rateLimited"),
      ),
    ).toBe("rateLimited")
    expect(
      confirmationError(new ApiError(409, "CONFLICT", "errors.conflict")),
    ).toBe("slotTaken")
  })

  it("posts same-origin challenge and booking bodies without putting secrets in URLs", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: {
              challengeHandle: HANDLE,
              expiresAt: "2026-01-07T07:05:00.000Z",
            },
          }),
          { status: 202 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: {
              bookingCode: "ABCDEF123456",
              startsAt: summary.startsAt,
              endsAt: "2026-01-07T07:30:00.000Z",
              status: "booked",
              depositStatus: "none",
              manageToken: null,
            },
          }),
          { status: 201 },
        ),
      )
    vi.stubGlobal("fetch", fetcher)
    await requestChallenge("synthetic-clinic", "+201000000000")
    const request = bookingRequestFor(
      summary,
      {
        fullName: "Synthetic Patient",
        phoneE164: "+201000000000",
        code: "123456",
        reminderOptIn: false,
      },
      { challengeHandle: HANDLE, expiresAt: "2026-01-07T07:05:00.000Z" },
    )
    await submitOnlineBooking("synthetic-clinic", request)
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
      "/v1/public/clinics/synthetic-clinic/challenges",
      "/v1/public/clinics/synthetic-clinic/bookings",
    ])
    expect(fetcher.mock.calls[1]?.[1]?.body).toContain('"code":"123456"')
    expect(fetcher.mock.calls[1]?.[1]?.body).toContain('"reminderOptIn":false')
  })
})
