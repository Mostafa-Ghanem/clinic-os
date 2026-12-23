import { translate } from "@clinic-os/i18n"
import type { ClinicProfile } from "@clinic-os/shared/administration"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { ApiError } from "../../lib/client.ts"
import {
  appointmentsPathFor,
  bookedWarningFor,
  buildExceptionPayload,
  buildSchedulePayload,
  canStartSave,
  canWriteSchedule,
  createSchedule,
  createScheduleException,
  deleteSchedule,
  EGYPT_WEEKDAYS,
  getClinicProfile,
  getScheduleExceptions,
  getSchedules,
  INITIAL_SCHEDULE_FORM,
  WorkingHours,
} from "./hours.tsx"

const CLINIC_A = "0195f2a0-6c1d-7a00-8000-0000000000c1"
const PROVIDER_1 = "0195f2a0-6c1d-7a00-8000-0000000000a1"
const BRANCH_1 = "0195f2a0-6c1d-7a00-8000-0000000000b1"
const SCHED_1 = "0195f2a0-6c1d-7a00-8000-0000000000d1"
const EXC_1 = "0195f2a0-6c1d-7a00-8000-0000000000e1"
const REQUEST_ID = "c8081953-2181-4436-8fc6-3c3c50ad50ab"

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  })
}

function seededClient(profile: ClinicProfile): QueryClient {
  const client = new QueryClient()
  client.setQueryData(["administration", CLINIC_A, "profile"], profile)
  client.setQueryData(
    ["administration", CLINIC_A, "schedules", PROVIDER_1, BRANCH_1],
    {
      data: [
        {
          id: SCHED_1,
          providerId: PROVIDER_1,
          branchId: BRANCH_1,
          weekday: 6,
          startTime: "18:00",
          endTime: "24:00",
          slotMin: 15,
        },
      ],
      page: 1,
      pageSize: 20,
      total: 1,
    },
  )
  client.setQueryData(
    ["administration", CLINIC_A, "schedule-exceptions", PROVIDER_1, BRANCH_1],
    { data: [], page: 1, pageSize: 20, total: 0 },
  )
  return client
}

describe("working hours and days off", () => {
  it("renders ساعات العمل and Saturday first for owner", () => {
    const profile: ClinicProfile = {
      clinic: { id: CLINIC_A, name: "عيادة النور" },
      branches: [
        { id: BRANCH_1, name: "فرع المعادي", address: null, phone: null },
      ],
      providers: [
        {
          id: PROVIDER_1,
          displayName: "د. كريم حسن",
          specialtyCode: null,
          licenseNo: null,
        },
      ],
    }
    const client = seededClient(profile)
    const html = renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <WorkingHours
          locale="ar"
          membership={{ clinicId: CLINIC_A, role: "owner" }}
        />
      </QueryClientProvider>,
    )

    expect(html).toContain('dir="rtl"')
    expect(html).toContain("ساعات العمل")
    expect(EGYPT_WEEKDAYS).toEqual([6, 7, 1, 2, 3, 4, 5])
    expect(INITIAL_SCHEDULE_FORM.weekday).toBe(6)
    expect(html.indexOf("السبت")).toBeLessThan(html.indexOf("الأحد"))
    expect(html).toContain("18:00–24:00")
    expect(html).toContain("ما بعد منتصف الليل يُسجَّل في اليوم التالي")
  })

  it("forbids secretary with zero network requests", () => {
    const fetchMock = vi.fn()
    vi.stubGlobal("fetch", fetchMock)
    expect(canWriteSchedule("secretary")).toBe(false)

    const client = new QueryClient()
    const html = renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <WorkingHours
          locale="ar"
          membership={{ clinicId: CLINIC_A, role: "secretary" }}
        />
      </QueryClientProvider>,
    )

    expect(html).toContain(translate("ar", "errors.forbidden"))
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("sends 18:00-24:00 unchanged and weekday 6 for Saturday", () => {
    const payload = buildSchedulePayload(PROVIDER_1, BRANCH_1, {
      weekday: 6,
      startTime: "18:00",
      endTime: "24:00",
      slotMin: "15",
    })
    expect(payload).toEqual({
      providerId: PROVIDER_1,
      branchId: BRANCH_1,
      weekday: 6,
      startTime: "18:00",
      endTime: "24:00",
      slotMin: 15,
    })
  })

  it("omits times for day off and sends nothing when extra lacks endTime", () => {
    const offPayload = buildExceptionPayload(PROVIDER_1, BRANCH_1, {
      date: "2026-01-10",
      kind: "off",
      startTime: "18:00",
      endTime: "24:00",
      reason: "إجازة",
    })
    expect(offPayload).toEqual({
      providerId: PROVIDER_1,
      branchId: BRANCH_1,
      date: "2026-01-10",
      kind: "off",
      reason: "إجازة",
    })
    expect(offPayload).not.toHaveProperty("startTime")
    expect(offPayload).not.toHaveProperty("endTime")

    const missingEnd = buildExceptionPayload(PROVIDER_1, BRANCH_1, {
      date: "2026-01-10",
      kind: "extra",
      startTime: "18:00",
      endTime: "",
      reason: "",
    })
    expect(missingEnd).toBeNull()
  })

  it("handles 409 conflict, bookedCount 2 on day off, and mocked fetch endpoints", async () => {
    const fetchMock = vi.fn(
      async (input: string | URL | Request, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input.toString()
        if (url.endsWith("/profile")) {
          return jsonResponse({
            data: {
              clinic: { id: CLINIC_A, name: "عيادة النور" },
              branches: [],
              providers: [],
            },
          })
        }
        if (url.includes("/schedules?") && init?.method === undefined) {
          return jsonResponse({ data: [], page: 1, pageSize: 20, total: 0 })
        }
        if (url.endsWith("/schedules") && init?.method === "POST") {
          return jsonResponse(
            {
              error: {
                code: "CONFLICT",
                messageKey: "errors.conflict",
                requestId: REQUEST_ID,
              },
            },
            409,
          )
        }
        if (
          url.endsWith(`/schedules/${SCHED_1}`) &&
          init?.method === "DELETE"
        ) {
          return new Response(null, { status: 204 })
        }
        if (
          url.includes("/schedule-exceptions?") &&
          init?.method === undefined
        ) {
          return jsonResponse({ data: [], page: 1, pageSize: 20, total: 0 })
        }
        if (url.endsWith("/schedule-exceptions") && init?.method === "POST") {
          return jsonResponse(
            {
              data: {
                id: EXC_1,
                providerId: PROVIDER_1,
                branchId: BRANCH_1,
                date: "2026-01-10",
                kind: "off",
                startTime: null,
                endTime: null,
                reason: null,
              },
              bookedCount: 2,
            },
            201,
          )
        }
        return jsonResponse({}, 500)
      },
    )
    vi.stubGlobal("fetch", fetchMock)

    const profile = await getClinicProfile(CLINIC_A)
    expect(profile.clinic.id).toBe(CLINIC_A)

    const schedules = await getSchedules(CLINIC_A, PROVIDER_1, BRANCH_1)
    expect(schedules.total).toBe(0)

    await expect(
      createSchedule(CLINIC_A, {
        providerId: PROVIDER_1,
        branchId: BRANCH_1,
        weekday: 6,
        startTime: "18:00",
        endTime: "24:00",
        slotMin: 15,
      }),
    ).rejects.toMatchObject({
      status: 409,
      code: "CONFLICT",
    } satisfies Partial<ApiError>)

    const deleted = await deleteSchedule(CLINIC_A, SCHED_1)
    expect(deleted).toBeUndefined()

    const exceptions = await getScheduleExceptions(
      CLINIC_A,
      PROVIDER_1,
      BRANCH_1,
    )
    expect(exceptions.total).toBe(0)

    const offResult = await createScheduleException(CLINIC_A, {
      providerId: PROVIDER_1,
      branchId: BRANCH_1,
      date: "2026-01-10",
      kind: "off",
    })
    expect(offResult.bookedCount).toBe(2)
  })

  it("shows the booked warning only for a day off with bookings", () => {
    expect(bookedWarningFor({ kind: "off", date: "2026-01-10" }, 2)).toEqual({
      date: "2026-01-10",
      count: 2,
    })
    expect(bookedWarningFor({ kind: "off", date: "2026-01-10" }, 0)).toBeNull()
    expect(
      bookedWarningFor({ kind: "extra", date: "2026-01-10" }, 2),
    ).toBeNull()
  })

  it("links the booked warning to that date's reception appointments", () => {
    expect(appointmentsPathFor(CLINIC_A, "2026-01-10")).toBe(
      `/reception/clinics/${CLINIC_A}/appointments?date=2026-01-10`,
    )
    expect(appointmentsPathFor("a/b c", "2026-01-10")).toBe(
      "/reception/clinics/a%2Fb%20c/appointments?date=2026-01-10",
    )
  })

  it("blocks a second save while one is pending or no selection exists", () => {
    expect(canStartSave(false, true)).toBe(true)
    expect(canStartSave(true, true)).toBe(false)
    expect(canStartSave(false, false)).toBe(false)
  })
})
