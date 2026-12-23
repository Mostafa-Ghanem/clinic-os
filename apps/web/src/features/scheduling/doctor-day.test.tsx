import type {
  Appointment,
  AppointmentBookingOptions,
} from "@clinic-os/shared/appointments"
import { cairoDate } from "@clinic-os/shared/free-slots"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, describe, expect, it, vi } from "vitest"
import { ApiError } from "../../lib/client.ts"
import {
  activeProviderId,
  canShowPatientLink,
  canViewDoctorDay,
  DoctorDay,
  type DoctorDayProps,
  dayQueryFor,
  defaultProviderId,
  doctorAction,
  getDayAppointments,
  INITIAL_DAY_CHOICE,
  isPlanningDate,
  patchAppointment,
  withDayChoice,
} from "./doctor-day.tsx"

const CLINIC = "0195f2a0-6c1d-7a00-8000-0000000000c1"
const CLINIC_B = "0195f2a0-6c1d-7a00-8000-0000000000c2"
const SELF = "0195f2a0-6c1d-7a00-8000-0000000000a1"
const OTHER = "0195f2a0-6c1d-7a00-8000-0000000000a2"
const BRANCH = "0195f2a0-6c1d-7a00-8000-0000000000b1"
const SERVICE = "0195f2a0-6c1d-7a00-8000-0000000000d1"
const PATIENT = "0195f2a0-6c1d-7a00-8000-0000000000e1"
const BOOKED_ID = "0195f2a0-6c1d-7a00-8000-0000000000f1"
const ARRIVED_ID = "0195f2a0-6c1d-7a00-8000-0000000000f2"
const NOW = "2026-01-07T07:00:00.000Z"
const LATE_NOW = "2026-01-07T22:00:00.000Z"
const PATIENT_NAME = "مريض تجريبي أ"
const REQUEST_ID = "c8081953-2181-4436-8fc6-3c3c50ad50ab"

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function provider(id: string, name: string, isSelf: boolean) {
  return { id, name, isSelf }
}

function optionsWith(
  providers: AppointmentBookingOptions["data"]["providers"],
): AppointmentBookingOptions {
  return {
    data: {
      branches: [{ id: BRANCH, name: "فرع المعادي" }],
      providers,
      services: [
        { id: SERVICE, nameAr: "كشف", nameEn: "Consultation", durationMin: 30 },
      ],
      rooms: [],
    },
  }
}

function appointment(
  id: string,
  status: Appointment["status"],
  startsAt: string,
  providerId: string,
): Appointment {
  return {
    id,
    patientId: PATIENT,
    patientName: PATIENT_NAME,
    providerId,
    branchId: BRANCH,
    serviceId: SERVICE,
    roomId: null,
    startsAt,
    endsAt: startsAt.replace("07:00", "07:30").replace("08:00", "08:30"),
    status,
    source: "phone",
    bookingCode: "ABCD0123EF45",
    notes: null,
    createdAt: NOW,
    updatedAt: NOW,
  }
}

function listOf(data: Appointment[], total = data.length) {
  return { data, page: 1, pageSize: 20, total }
}

function seededClient(
  clinicId: string,
  options: AppointmentBookingOptions,
  day?: { date: string; providerId: string; list: ReturnType<typeof listOf> },
): QueryClient {
  const client = new QueryClient()
  client.setQueryData(["appointments", clinicId, "options"], options)
  if (day !== undefined) {
    client.setQueryData(
      ["appointments", clinicId, "day", day.date, null, day.providerId, 1],
      day.list,
    )
  }
  return client
}

function render(
  client: QueryClient,
  props: Partial<DoctorDayProps> = {},
): string {
  const merged: DoctorDayProps = {
    locale: "ar",
    membership: { clinicId: CLINIC, role: "doctor" },
    now: NOW,
    ...props,
  }
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <DoctorDay {...merged} />
    </QueryClientProvider>,
  )
}

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  })
}

describe("doctor day calendar SSR", () => {
  it("renders the Arabic RTL heading and controls", () => {
    const markup = render(
      seededClient(CLINIC, optionsWith([provider(SELF, "أحمد", true)])),
    )

    expect(markup).toContain('lang="ar" dir="rtl"')
    expect(markup).toContain(">تقويم الطبيب</h1>")
  })

  it("shows the Cairo time island and booked status in English", () => {
    const list = listOf([
      appointment(BOOKED_ID, "booked", "2026-01-07T07:00:00.000Z", OTHER),
    ])
    const markup = render(
      seededClient(CLINIC, optionsWith([provider(OTHER, "Basma", false)]), {
        date: "2026-01-07",
        providerId: OTHER,
        list,
      }),
      { locale: "en" },
    )

    expect(markup).toContain('lang="en" dir="ltr"')
    expect(markup).toContain(">09:00–09:30</td>")
    expect(markup).toContain(">Booked</td>")
  })

  it("uses the Cairo calendar day for a frozen late-evening instant", () => {
    expect(cairoDate(LATE_NOW)).toBe("2026-01-08")
    const markup = render(
      seededClient(CLINIC, optionsWith([provider(SELF, "أحمد", true)])),
      { now: LATE_NOW },
    )
    expect(markup).toContain('value="2026-01-08"')
  })

  it("shows the enter-room action only on the doctor's own arrived appointment", () => {
    const list = listOf([
      appointment(ARRIVED_ID, "arrived", "2026-01-07T08:00:00.000Z", SELF),
    ])
    const markup = render(
      seededClient(CLINIC, optionsWith([provider(SELF, "أحمد", true)]), {
        date: "2026-01-07",
        providerId: SELF,
        list,
      }),
    )

    expect(markup).toContain(">إدخال المريض</button>")
  })

  it("hides the action on a booked appointment and on another provider's day", () => {
    const bookedOwn = listOf([
      appointment(BOOKED_ID, "booked", "2026-01-07T07:00:00.000Z", SELF),
    ])
    const ownBooked = render(
      seededClient(CLINIC, optionsWith([provider(SELF, "أحمد", true)]), {
        date: "2026-01-07",
        providerId: SELF,
        list: bookedOwn,
      }),
    )
    expect(ownBooked).not.toContain("إدخال المريض")

    const otherArrived = listOf([
      appointment(ARRIVED_ID, "arrived", "2026-01-07T08:00:00.000Z", OTHER),
    ])
    const otherDay = render(
      seededClient(CLINIC, optionsWith([provider(OTHER, "Basma", false)]), {
        date: "2026-01-07",
        providerId: OTHER,
        list: otherArrived,
      }),
    )
    expect(otherDay).not.toContain("إدخال المريض")
  })

  it("defaults to the second provider marked isSelf and shows that day", () => {
    const options = optionsWith([
      provider(OTHER, "Basma", false),
      provider(SELF, "أحمد", true),
    ])
    expect(defaultProviderId(options.data)).toBe(SELF)
    const list = listOf([
      appointment(ARRIVED_ID, "arrived", "2026-01-07T08:00:00.000Z", SELF),
    ])
    const markup = render(
      seededClient(CLINIC, options, {
        date: "2026-01-07",
        providerId: SELF,
        list,
      }),
    )
    expect(markup).toContain(`value="${SELF}" selected=""`)
  })

  it("renders the loading state when the day list is not loaded", () => {
    const markup = render(
      seededClient(CLINIC, optionsWith([provider(SELF, "أحمد", true)])),
    )
    expect(markup).toContain("جاري التحميل")
  })

  it("renders the empty state for a day with no appointments", () => {
    const markup = render(
      seededClient(CLINIC, optionsWith([provider(SELF, "أحمد", true)]), {
        date: "2026-01-07",
        providerId: SELF,
        list: listOf([]),
      }),
    )
    expect(markup).toContain("لا توجد نتائج")
    expect(markup).not.toContain("<table")
  })

  it("exposes Next on page 1 when the total is 21", () => {
    const list = listOf(
      [appointment(BOOKED_ID, "booked", "2026-01-07T07:00:00.000Z", SELF)],
      21,
    )
    const markup = render(
      seededClient(CLINIC, optionsWith([provider(SELF, "أحمد", true)]), {
        date: "2026-01-07",
        providerId: SELF,
        list,
      }),
    )
    expect(markup).toContain(">التالي</button>")
    expect(markup).not.toMatch(/disabled=""[^>]*>التالي<\/button>/)
  })

  it("clears the previous clinic's data when switching clinics", () => {
    const list = listOf([
      appointment(BOOKED_ID, "booked", "2026-01-07T07:00:00.000Z", SELF),
    ])
    const client = seededClient(
      CLINIC,
      optionsWith([provider(SELF, "أحمد", true)]),
      {
        date: "2026-01-07",
        providerId: SELF,
        list,
      },
    )
    const markup = render(client, {
      membership: { clinicId: CLINIC_B, role: "doctor" },
    })

    expect(markup).not.toContain(PATIENT_NAME)
  })

  it("shows the patient name as a link only with patients:read", () => {
    const list = listOf([
      appointment(BOOKED_ID, "booked", "2026-01-07T07:00:00.000Z", SELF),
    ])
    const client = seededClient(
      CLINIC,
      optionsWith([provider(SELF, "أحمد", true)]),
      {
        date: "2026-01-07",
        providerId: SELF,
        list,
      },
    )
    expect(render(client)).toContain(
      `href="/app/clinics/${CLINIC}/patients/${PATIENT}"`,
    )
    expect(canShowPatientLink("accountant")).toBe(false)
  })
})

describe("access and default selection", () => {
  it("denies accountants and makes zero requests", async () => {
    const fetchMock = vi.fn<typeof fetch>()
    vi.stubGlobal("fetch", fetchMock)

    expect(canViewDoctorDay("accountant")).toBe(false)
    const markup = render(new QueryClient(), {
      membership: { clinicId: CLINIC, role: "accountant" },
    })

    expect(markup).not.toContain("إدخال المريض")
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("issues no list request when options have no providers", () => {
    const options = optionsWith([])
    expect(activeProviderId(options.data, null)).toBeNull()
    expect(dayQueryFor(options.data, INITIAL_DAY_CHOICE, NOW)).toBeNull()
  })

  it("falls back to the first sorted provider when none is isSelf", () => {
    const options = optionsWith([
      provider(SELF, "Zaki", false),
      provider(OTHER, "Basma", false),
    ])
    expect(defaultProviderId(options.data)).toBe(OTHER)
  })

  it("ignores a chosen provider that is not an active option", () => {
    const options = optionsWith([provider(OTHER, "Basma", true)])
    expect(activeProviderId(options.data, SELF)).toBe(OTHER)
  })

  it("resets the page on provider, date and branch changes", () => {
    const paged = withDayChoice(INITIAL_DAY_CHOICE, { page: 2 })
    expect(paged.page).toBe(2)
    expect(withDayChoice(paged, { providerId: OTHER }).page).toBe(1)
    expect(withDayChoice(paged, { date: "2026-01-08" }).page).toBe(1)
    expect(withDayChoice(paged, { branchId: BRANCH }).page).toBe(1)
  })

  it("requires a valid planning date", () => {
    expect(isPlanningDate("2026-01-07")).toBe(true)
    expect(isPlanningDate("2026-02-29")).toBe(false)
    expect(isPlanningDate("2100-01-01")).toBe(false)
    expect(isPlanningDate("")).toBe(false)
  })
})

describe("doctor action", () => {
  it("maps arrived to in_room and in_room to done for the doctor's own provider only", () => {
    const arrived = appointment(
      ARRIVED_ID,
      "arrived",
      "2026-01-07T08:00:00.000Z",
      SELF,
    )
    const inRoom = { ...arrived, status: "in_room" as const }
    expect(doctorAction(arrived, SELF, "doctor")?.status).toBe("in_room")
    expect(doctorAction(inRoom, SELF, "doctor")?.status).toBe("done")
    expect(doctorAction(arrived, OTHER, "doctor")).toBeNull()
    expect(doctorAction(arrived, SELF, "secretary")).toBeNull()
  })
})

describe("wire requests", () => {
  it("sends the day query with branch, provider, page and pageSize", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(jsonResponse(listOf([], 21), 200))
    vi.stubGlobal("fetch", fetchMock)

    await getDayAppointments(CLINIC, {
      date: "2026-01-07",
      branchId: BRANCH,
      providerId: SELF,
      page: 2,
    })

    const url = String(fetchMock.mock.calls[0]?.[0])
    expect(url).toBe(
      `/v1/clinics/${CLINIC}/appointments?date=2026-01-07&providerId=${SELF}&page=2&pageSize=20&branchId=${BRANCH}`,
    )
  })

  it("patches a transition through the shared envelope", async () => {
    const updated = {
      ...appointment(ARRIVED_ID, "in_room", "2026-01-07T08:00:00.000Z", SELF),
    }
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(jsonResponse({ data: updated }, 200))
    vi.stubGlobal("fetch", fetchMock)

    const result = await patchAppointment(CLINIC, ARRIVED_ID, {
      action: "transition",
      status: "in_room",
    })

    expect(result.status).toBe("in_room")
    const init = fetchMock.mock.calls[0]?.[1]
    expect(init?.method).toBe("PATCH")
    expect(JSON.parse(String(init?.body))).toEqual({
      action: "transition",
      status: "in_room",
    })
  })

  it("maps a conflict from PATCH to errors.conflict", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>().mockResolvedValue(
        jsonResponse(
          {
            error: {
              code: "CONFLICT",
              messageKey: "errors.conflict",
              requestId: REQUEST_ID,
            },
          },
          409,
        ),
      ),
    )

    const error = await patchAppointment(CLINIC, ARRIVED_ID, {
      action: "transition",
      status: "done",
    }).catch((caught: unknown) => caught)

    expect(error).toBeInstanceOf(ApiError)
    expect(error).toMatchObject({ status: 409, messageKey: "errors.conflict" })
  })
})
