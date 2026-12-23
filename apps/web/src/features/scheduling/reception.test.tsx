import type {
  Appointment,
  AppointmentBookingOptions,
} from "@clinic-os/shared/appointments"
import type { Patient } from "@clinic-os/shared/patients"
import type { Role } from "@clinic-os/shared/permissions"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, describe, expect, it, vi } from "vitest"
import { ApiError } from "../../lib/client.ts"
import {
  afterBooked,
  afterSlotConflict,
  type Booking,
  bookingRequest,
  canBookAppointments,
  canChangeStatus,
  canViewReception,
  createAppointment,
  getOfferedSlots,
  initialBooking,
  ReceptionAppointments,
  receptionDayQueryOf,
  receptionErrorKey,
  searchPatients,
  statusActions,
  withBookingPatient,
  withBookingScope,
  withBookingSlot,
  withBookingSource,
} from "./reception.tsx"

const CLINIC = "0195f2a0-6c1d-7a00-8000-0000000000c1"
const SELF = "0195f2a0-6c1d-7a00-8000-0000000000a1"
const BRANCH = "0195f2a0-6c1d-7a00-8000-0000000000b1"
const SERVICE = "0195f2a0-6c1d-7a00-8000-0000000000d1"
const SERVICE_B = "0195f2a0-6c1d-7a00-8000-0000000000d2"
const PATIENT = "0195f2a0-6c1d-7a00-8000-0000000000e1"
const APPT = "0195f2a0-6c1d-7a00-8000-0000000000f1"
const NOW = "2026-01-07T07:00:00.000Z"
const SLOT_0900_CAIRO = "2026-01-07T07:00:00.000Z"
const SLOT_END = "2026-01-07T07:30:00.000Z"
const SYNTHETIC_CODE = "ABCD0123EF45"

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function options(): AppointmentBookingOptions {
  return {
    data: {
      branches: [{ id: BRANCH, name: "فرع المعادي" }],
      providers: [{ id: SELF, name: "د. أحمد", isSelf: true }],
      services: [
        { id: SERVICE, nameAr: "كشف", nameEn: "Consultation", durationMin: 30 },
        { id: SERVICE_B, nameAr: "متابعة", nameEn: null, durationMin: 15 },
      ],
      rooms: [],
    },
  }
}

function appointment(
  status: Appointment["status"],
  startsAt = SLOT_0900_CAIRO,
  endsAt = SLOT_END,
): Appointment {
  return {
    id: APPT,
    patientId: PATIENT,
    patientName: "مريض تجريبي",
    providerId: SELF,
    branchId: BRANCH,
    serviceId: SERVICE,
    roomId: null,
    startsAt,
    endsAt,
    status,
    source: "phone",
    bookingCode: SYNTHETIC_CODE,
    notes: null,
    createdAt: NOW,
    updatedAt: NOW,
  }
}

const SUMMARY = {
  id: PATIENT,
  fullName: "مريض تجريبي",
  phoneE164: "+201001234567",
}

function bookingReady(overrides: Partial<Booking> = {}): Booking {
  return {
    ...initialBooking(NOW),
    patient: SUMMARY,
    branchId: BRANCH,
    providerId: SELF,
    serviceId: SERVICE,
    startsAt: SLOT_0900_CAIRO,
    ...overrides,
  }
}

const OFFERED = [{ startsAt: SLOT_0900_CAIRO, endsAt: SLOT_END }]

function seededClient(): QueryClient {
  const client = new QueryClient()
  client.setQueryData(["appointments", CLINIC, "options"], options())
  client.setQueryData(
    ["appointments", CLINIC, "day", "2026-01-07", null, null, 1],
    {
      data: [appointment("booked")],
      page: 1,
      pageSize: 20,
      total: 1,
    },
  )
  return client
}

function render(role: Role, client: QueryClient = seededClient()): string {
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <ReceptionAppointments
        locale="ar"
        membership={{ clinicId: CLINIC, role }}
        now={NOW}
      />
    </QueryClientProvider>,
  )
}

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  })
}

function stubFetch(response: Response) {
  const fetchMock = vi.fn(
    async (_input: RequestInfo | URL, _init?: RequestInit) => response.clone(),
  )
  vi.stubGlobal("fetch", fetchMock)
  return fetchMock
}

function requestUrl(fetchMock: ReturnType<typeof stubFetch>, index = 0) {
  const call = fetchMock.mock.calls[index]
  if (call === undefined) throw new Error("No request recorded")
  return new URL(String(call[0]), "https://clinic.test")
}

describe("reception appointments SSR", () => {
  it("renders the Arabic RTL heading and the LTR booking code", () => {
    const markup = render("secretary")

    expect(markup).toContain('lang="ar" dir="rtl"')
    expect(markup).toContain(">مواعيد الاستقبال</h1>")
    expect(markup).toContain(`dir="ltr">${SYNTHETIC_CODE}<`)
  })

  it("shows phone booking to a secretary with status actions", () => {
    const markup = render("secretary")

    expect(markup).toContain(">حجز هاتفي<")
    expect(markup).toContain(">حضور مباشر<")
    expect(markup).toContain('type="submit"')
  })

  it("shows no booking or transition controls to a doctor", () => {
    const markup = render("doctor")

    expect(markup).toContain(">مواعيد الاستقبال</h1>")
    expect(markup).not.toContain(">حجز هاتفي<")
    expect(markup).not.toContain('type="submit"')
    expect(markup).not.toContain(">وصل</button>")
    expect(markup).not.toContain(">ملغى</button>")
  })

  it("makes zero requests for a role without appointments:read", () => {
    const fetchMock = stubFetch(jsonResponse({}, 200))
    const client = new QueryClient()
    const markup = render("accountant", client)

    expect(markup).toContain("ليس لديك صلاحية")
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe("role gates", () => {
  it("grants booking only with appointments:write and patients:read", () => {
    expect(canBookAppointments("secretary")).toBe(true)
    expect(canBookAppointments("owner")).toBe(true)
    expect(canBookAppointments("doctor")).toBe(false)
    expect(canBookAppointments("nurse")).toBe(false)
    expect(canChangeStatus("doctor")).toBe(false)
    expect(canChangeStatus("secretary")).toBe(true)
    expect(canViewReception("accountant")).toBe(false)
  })
})

describe("booking request", () => {
  it("submits the offered 09:00 Cairo slot as full UTC milliseconds with phone source", () => {
    expect(bookingRequest(bookingReady(), OFFERED)).toEqual({
      patientId: PATIENT,
      branchId: BRANCH,
      providerId: SELF,
      serviceId: SERVICE,
      startsAt: "2026-01-07T07:00:00.000Z",
      source: "phone",
    })
  })

  it("submits walk_in when the walk-in source is chosen", () => {
    const body = bookingRequest(
      withBookingSource(bookingReady(), "walk_in"),
      OFFERED,
    )
    expect(body?.source).toBe("walk_in")
  })

  it("never builds a body for a slot the server did not offer", () => {
    expect(bookingRequest(bookingReady(), [])).toBeNull()
    expect(bookingRequest(bookingReady({ startsAt: null }), OFFERED)).toBeNull()
    expect(bookingRequest(bookingReady({ patient: null }), OFFERED)).toBeNull()
  })

  it("drops the slot when the service changes so no stale POST is built", () => {
    const changed = withBookingScope(bookingReady(), {
      serviceId: SERVICE_B,
    })
    expect(changed.startsAt).toBeNull()
    expect(bookingRequest(changed, OFFERED)).toBeNull()
  })

  it("drops the slot on date, branch or provider change and keeps the patient", () => {
    for (const change of [
      { date: "2026-01-08" },
      { branchId: null },
      { providerId: null },
    ]) {
      const next = withBookingScope(bookingReady(), change)
      expect(next.startsAt).toBeNull()
      expect(next.patient).toEqual(SUMMARY)
    }
  })

  it("keeps the patient, source and scope after a 409 and clears only the slot", () => {
    const conflicted = afterSlotConflict(bookingReady({ source: "walk_in" }))
    expect(conflicted.patient).toEqual(SUMMARY)
    expect(conflicted.source).toBe("walk_in")
    expect(conflicted.branchId).toBe(BRANCH)
    expect(conflicted.serviceId).toBe(SERVICE)
    expect(conflicted.startsAt).toBeNull()
  })

  it("resets patient and slot after a confirmed booking", () => {
    const done = afterBooked(bookingReady())
    expect(done.patient).toBeNull()
    expect(done.startsAt).toBeNull()
    expect(done.serviceId).toBe(SERVICE)
  })

  it("selects exactly one patient and can replace it", () => {
    const picked = withBookingPatient(initialBooking(NOW), SUMMARY)
    expect(picked.patient).toEqual(SUMMARY)
    expect(withBookingPatient(picked, null).patient).toBeNull()
    expect(withBookingSlot(picked, SLOT_0900_CAIRO).startsAt).toBe(
      SLOT_0900_CAIRO,
    )
  })
})

describe("status actions", () => {
  it("offers only in_room and cancelled after booked to arrived", () => {
    expect(
      statusActions(appointment("arrived"), "2026-01-07T06:00:00.000Z"),
    ).toEqual(["in_room", "cancelled"])
  })

  it("hides no_show at endsAt minus one millisecond and shows it at endsAt", () => {
    const booked = appointment("booked")
    const justBefore = new Date(Date.parse(SLOT_END) - 1).toISOString()
    expect(statusActions(booked, justBefore)).not.toContain("no_show")
    expect(statusActions(booked, SLOT_END)).toContain("no_show")
  })

  it("offers no action for terminal statuses", () => {
    expect(statusActions(appointment("done"), NOW)).toEqual([])
    expect(statusActions(appointment("cancelled"), NOW)).toEqual([])
  })
})

describe("wire contracts", () => {
  it("posts the strict six-field body and reads the 201 envelope", async () => {
    const fetchMock = stubFetch(
      jsonResponse({ data: appointment("booked") }, 201),
    )
    const body = bookingRequest(bookingReady(), OFFERED)
    if (body === null) throw new Error("expected a body")

    const created = await createAppointment(CLINIC, body)

    expect(created.bookingCode).toBe(SYNTHETIC_CODE)
    const call = fetchMock.mock.calls[0]
    expect(call?.[1]?.method).toBe("POST")
    expect(JSON.parse(String(call?.[1]?.body))).toEqual({
      patientId: PATIENT,
      branchId: BRANCH,
      providerId: SELF,
      serviceId: SERVICE,
      startsAt: SLOT_0900_CAIRO,
      source: "phone",
    })
  })

  it("maps a 409 slot conflict to an ApiError the screen can detect", async () => {
    stubFetch(
      jsonResponse(
        {
          error: {
            code: "CONFLICT",
            messageKey: "errors.conflict",
            requestId: "c8081953-2181-4436-8fc6-3c3c50ad50ab",
          },
        },
        409,
      ),
    )
    const body = bookingRequest(bookingReady(), OFFERED)
    if (body === null) throw new Error("expected a body")

    const error: unknown = await createAppointment(CLINIC, body).catch(
      (caught: unknown) => caught,
    )
    expect(error).toBeInstanceOf(ApiError)
    expect(error instanceof ApiError && error.status).toBe(409)
    expect(receptionErrorKey(error)).toBe("errors.conflict")
  })

  it("requests slots with typed scope and no room", async () => {
    const fetchMock = stubFetch(jsonResponse({ data: [] }, 200))

    await getOfferedSlots(CLINIC, {
      date: "2026-01-07",
      branchId: BRANCH,
      providerId: SELF,
      serviceId: SERVICE,
    })

    const url = requestUrl(fetchMock)
    expect(url.pathname).toBe(`/v1/clinics/${CLINIC}/appointment-slots`)
    expect(url.searchParams.get("date")).toBe("2026-01-07")
    expect(url.searchParams.has("roomId")).toBe(false)
  })

  it("searches patients with the submitted q and returns the single match", async () => {
    const patient: Patient = {
      id: PATIENT,
      fullName: "مريض تجريبي",
      sex: "unknown",
      birthDate: null,
      phoneE164: SUMMARY.phoneE164,
      nationalId: null,
      address: null,
      bloodGroup: null,
      emergencyContact: null,
      createdAt: NOW,
      updatedAt: NOW,
    }
    const fetchMock = stubFetch(
      jsonResponse({ data: [patient], page: 1, pageSize: 20, total: 1 }, 200),
    )

    const result = await searchPatients(CLINIC, "01001")

    expect(result.data).toHaveLength(1)
    const url = requestUrl(fetchMock)
    expect(url.pathname).toBe(`/v1/clinics/${CLINIC}/patients`)
    expect(url.searchParams.get("q")).toBe("01001")
  })
})

describe("day query", () => {
  it("defaults to the Cairo day of now with no filters", () => {
    expect(
      receptionDayQueryOf(
        { date: null, providerId: null, branchId: null, page: 1 },
        "2026-01-07T22:30:00.000Z",
      ),
    ).toEqual({ date: "2026-01-08", branchId: null, providerId: null, page: 1 })
  })
})
