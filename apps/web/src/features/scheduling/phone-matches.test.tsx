import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  canResolvePhoneMatches,
  canViewPhoneMatches,
  listPhoneMatches,
  PhoneMatchReview,
  phoneMatchesQueryKey,
  resolvePhoneMatch,
} from "./phone-matches.tsx"

const CLINIC_ID = "0195f2a0-6c1d-7a00-8000-000000000001"
const MATCH_ID = "0195f2a0-6c1d-7a00-8000-000000000002"
const APPT_ID = "0195f2a0-6c1d-7a00-8000-000000000003"

afterEach(() => vi.unstubAllGlobals())

describe("reception phone match review", () => {
  it("gates view and resolve permissions accurately", () => {
    expect(canViewPhoneMatches("secretary")).toBe(true)
    expect(canResolvePhoneMatches("secretary")).toBe(true)
    expect(canViewPhoneMatches("owner")).toBe(true)
    expect(canResolvePhoneMatches("owner")).toBe(true)
    expect(canViewPhoneMatches("doctor")).toBe(true)
    expect(canResolvePhoneMatches("doctor")).toBe(false)
    expect(canViewPhoneMatches("accountant")).toBe(false)
    expect(canResolvePhoneMatches("accountant")).toBe(false)
  })

  it("renders pending matches in Arabic and English with LTR islands", () => {
    const sample = {
      data: [
        {
          id: MATCH_ID,
          appointmentId: APPT_ID,
          bookingCode: "MCH123MCH123",
          startsAt: "2026-02-03T08:00:00.000Z",
          newPatientId: "0195f2a0-6c1d-7a00-8000-000000000004",
          newPatientName: "قريب بنفس الهاتف",
          matchedPatientId: "0195f2a0-6c1d-7a00-8000-000000000005",
          matchedPatientName: "مريض قديم",
          status: "pending" as const,
          createdAt: "2026-02-01T00:00:00.000Z",
        },
      ],
    }

    const render = (locale: "ar" | "en", role: "secretary" | "doctor") => {
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      })
      client.setQueryData(phoneMatchesQueryKey(CLINIC_ID), sample)
      return renderToStaticMarkup(
        <QueryClientProvider client={client}>
          <PhoneMatchReview
            locale={locale}
            membership={{ clinicId: CLINIC_ID, role }}
          />
        </QueryClientProvider>,
      )
    }

    const ar = render("ar", "secretary")
    expect(ar).toContain('lang="ar" dir="rtl"')
    expect(ar).toContain('<bdi dir="ltr">MCH123MCH123</bdi>')
    expect(ar).toContain("ربط بالملف الموجود")
    expect(ar).toContain("إبقاء الملفين منفصلين")

    const en = render("en", "secretary")
    expect(en).toContain('lang="en" dir="ltr"')
    expect(en).toContain("Link to existing file")
    expect(en).toContain("Keep separate")

    const doc = render("en", "doctor")
    expect(doc).toContain("MCH123MCH123")
    expect(doc).not.toContain("Link to existing file")
    expect(doc).not.toContain("Keep separate")
  })

  it("calls list and resolve endpoints with validated payloads", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ data: [] }), { status: 200 }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: {
              id: MATCH_ID,
              status: "linked",
              appointmentId: APPT_ID,
              patientId: "0195f2a0-6c1d-7a00-8000-000000000005",
            },
          }),
          { status: 200 },
        ),
      )
    vi.stubGlobal("fetch", fetcher)

    await listPhoneMatches(CLINIC_ID)
    await resolvePhoneMatch(CLINIC_ID, MATCH_ID, "link")

    expect(fetcher.mock.calls[0]?.[0]).toBe(
      `/v1/clinics/${CLINIC_ID}/booking-phone-matches`,
    )
    expect(fetcher.mock.calls[1]?.[0]).toBe(
      `/v1/clinics/${CLINIC_ID}/booking-phone-matches/${MATCH_ID}/resolve`,
    )
    expect(fetcher.mock.calls[1]?.[1]?.body).toBe('{"action":"link"}')
  })
})
