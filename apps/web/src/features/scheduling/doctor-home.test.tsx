import type { Appointment } from "@clinic-os/shared/appointments"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  canViewDoctorHome,
  countsOf,
  DoctorHome,
  DoctorHomeView,
  loadProviderDay,
  nextAppointment,
  openVisitFor,
} from "./doctor-home.tsx"

const CLINIC = "0195f2a0-6c1d-7a00-8000-0000000000c1"
const SELF = "0195f2a0-6c1d-7a00-8000-0000000000a1"
const BRANCH = "0195f2a0-6c1d-7a00-8000-0000000000b1"
const SERVICE = "0195f2a0-6c1d-7a00-8000-0000000000d1"
const PATIENT = "0195f2a0-6c1d-7a00-8000-0000000000e1"
const NOW = "2026-01-07T07:00:00.000Z"
const CODE = "ABCD0123EF45"
const NAME = "مريض تجريبي أ"

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function appt(
  id: number,
  status: Appointment["status"],
  startsAt: string,
): Appointment {
  return {
    id: `0195f2a0-6c1d-7a00-8000-00000000f10${id}`,
    patientId: PATIENT,
    patientName: NAME,
    providerId: SELF,
    branchId: BRANCH,
    serviceId: SERVICE,
    roomId: null,
    startsAt,
    endsAt: new Date(Date.parse(startsAt) + 30 * 60_000).toISOString(),
    status,
    source: "phone",
    bookingCode: CODE,
    notes: null,
    createdAt: NOW,
    updatedAt: NOW,
  }
}

// Fixture from the packet: 07:00 confirmed, 07:30 arrived, 08:00 done, 08:30 cancelled (UTC).
const DAY = [
  appt(1, "confirmed", "2026-01-07T07:00:00.000Z"),
  appt(2, "arrived", "2026-01-07T07:30:00.000Z"),
  appt(3, "done", "2026-01-07T08:00:00.000Z"),
  appt(4, "cancelled", "2026-01-07T08:30:00.000Z"),
]

describe("doctor home rules", () => {
  it("counts upcoming, waiting and completed across the whole day", () => {
    expect(countsOf(DAY)).toEqual({ upcoming: 1, waiting: 1, completed: 1 })
  })

  it("picks the 09:00 Cairo (07:00Z) confirmed row as next at the packet clock", () => {
    expect(nextAppointment(DAY, NOW)?.startsAt).toBe("2026-01-07T07:00:00.000Z")
  })

  it("skips terminal rows and anything before now", () => {
    expect(nextAppointment(DAY, "2026-01-07T07:45:00.000Z")).toBeNull()
    expect(
      nextAppointment([appt(5, "done", "2026-01-07T09:00:00.000Z")], NOW),
    ).toBeNull()
  })

  it("allows only appointments:read to view the home", () => {
    expect(canViewDoctorHome("doctor")).toBe(true)
    expect(canViewDoctorHome("accountant")).toBe(false)
  })
})

describe("provider day loading", () => {
  it("reads every page and totals both", async () => {
    const pages = [
      { data: [DAY[0]], page: 1, pageSize: 1, total: 2 },
      { data: [DAY[1]], page: 2, pageSize: 1, total: 2 },
    ]
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response(JSON.stringify(pages.shift()), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    )
    vi.stubGlobal("fetch", fetchMock)

    const rows = await loadProviderDay(CLINIC, "2026-01-07", SELF)

    expect(rows).toHaveLength(2)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    const url = new URL(String(fetchMock.mock.calls[0]?.[0]), "https://x.test")
    expect(url.searchParams.get("providerId")).toBe(SELF)
    expect(url.searchParams.has("branchId")).toBe(false)
  })

  it("rejects when a page fails so no partial counts are shown", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async (_input: RequestInfo | URL, _init?: RequestInit) =>
          new Response(
            JSON.stringify({
              error: {
                code: "INTERNAL_ERROR",
                messageKey: "errors.internal",
                requestId: "c8081953-2181-4436-8fc6-3c3c50ad50ab",
              },
            }),
            { status: 500, headers: { "Content-Type": "application/json" } },
          ),
      ),
    )
    await expect(loadProviderDay(CLINIC, "2026-01-07", SELF)).rejects.toThrow()
  })
})

describe("doctor home rendering", () => {
  function view(
    locale: "ar" | "en",
    props: Partial<Parameters<typeof DoctorHomeView>[0]> = {},
  ): string {
    return renderToStaticMarkup(
      <DoctorHomeView
        locale={locale}
        clinicId={CLINIC}
        phase="ready"
        counts={countsOf(DAY)}
        next={nextAppointment(DAY, NOW)}
        showPatientLink
        onRetry={() => undefined}
        controls={null}
        {...props}
      />,
    )
  }

  it("renders Arabic RTL with the three counts", () => {
    const markup = view("ar")
    expect(markup).toContain('lang="ar" dir="rtl"')
    expect(markup).toContain(">يومي</h1>")
    expect(markup).toContain("قادمون")
    expect(markup).toContain("في العيادة الآن")
    expect(markup).toContain("انتهوا")
    expect(markup).not.toContain(CODE)
  })

  it("shows the LTR booking code only when two patients share the name", () => {
    const twin = {
      ...appt(5, "confirmed", "2026-01-07T09:00:00.000Z"),
      patientId: "0195f2a0-6c1d-7a00-8000-0000000000f9",
    }
    const next = appt(2, "arrived", "2026-01-07T07:30:00.000Z")
    expect(view("ar", { rows: [next, twin], next })).toContain(
      `dir="ltr">${CODE}<`,
    )
  })

  it("renders English LTR", () => {
    const markup = view("en")
    expect(markup).toContain('lang="en" dir="ltr"')
    expect(markup).toContain("Coming up")
  })

  it("shows the scoped calendar link and the patient link only when allowed", () => {
    expect(view("ar")).toContain(`href="/app/clinics/${CLINIC}/calendar"`)
    expect(view("ar")).toContain(`href="/app/patients/${PATIENT}"`)
    const hidden = view("ar", { showPatientLink: false })
    expect(hidden).not.toContain(`/patients/${PATIENT}`)
  })

  it("shows the empty next state and a retry on error without counts", () => {
    expect(view("ar", { next: null })).toContain("لا يوجد موعد قادم")
    const failed = view("ar", { phase: "error", counts: null })
    expect(failed).toContain("إعادة المحاولة")
    expect(failed).not.toContain("قادمون")
  })
})

describe("doctor home guards", () => {
  it("makes zero requests without a membership or for an unauthorized role", () => {
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response("{}", { status: 200 }),
    )
    vi.stubGlobal("fetch", fetchMock)
    for (const membership of [
      null,
      { clinicId: CLINIC, role: "accountant" as const },
      { clinicId: BRANCH, role: "doctor" as const },
    ]) {
      const markup = renderToStaticMarkup(
        <QueryClientProvider client={new QueryClient()}>
          <DoctorHome
            locale="ar"
            membership={membership}
            clinicId={CLINIC}
            now={NOW}
          />
        </QueryClientProvider>,
      )
      expect(markup).toContain("ليس لديك صلاحية")
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe("bring patient in", () => {
  it("saves no visit when the patient could not be brought in", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response("{}", { status: 500 }))
    vi.stubGlobal("fetch", fetchMock)
    await expect(
      openVisitFor(CLINIC, appt(2, "arrived", NOW)),
    ).rejects.toThrow()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [, init] = fetchMock.mock.calls[0] ?? []
    expect(init?.method).toBe("PATCH")
    expect(String(init?.body)).toContain('"status":"in_room"')
  })

  it("does not move a patient who is already in the room", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response("{}", { status: 500 }))
    vi.stubGlobal("fetch", fetchMock)
    await expect(
      openVisitFor(CLINIC, appt(2, "in_room", NOW)),
    ).rejects.toThrow()
    expect(fetchMock.mock.calls[0]?.[1]?.method ?? "GET").toBe("GET")
  })
})
