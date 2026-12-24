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
import { namesSharedByPatients } from "./reception/day-board.tsx"
import {
  columnOf,
  createMoveQueue,
  nextColumn,
  sendStatus,
} from "./reception/moves.ts"
import { BookingForm } from "./reception/new-booking.tsx"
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
    ["appointments", CLINIC, "day", "board", "2026-01-07", null],
    [appointment("booked")],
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
  it("renders the Arabic RTL heading, with no file code for a unique name", () => {
    const markup = render("secretary")

    expect(markup).toContain('lang="ar" dir="rtl"')
    expect(markup).toContain(">مواعيد الاستقبال</h1>")
    expect(markup).not.toContain(SYNTHETIC_CODE)
  })

  it("shows the code only for names that two different patients share", () => {
    const row = (patientId: string, patientName: string) => ({
      patientId,
      patientName,
    })
    expect([
      ...namesSharedByPatients([
        row("1", "مريض أ"),
        row("2", "مريض أ"),
        row("3", "مريض ب"),
        row("3", "مريض ب"),
      ]),
    ]).toEqual(["مريض أ"])
  })

  it("opens new booking from the header for a secretary only", () => {
    expect(render("secretary")).toMatch(/aria-haspopup="dialog"[^>]*>حجز جديد</)
    expect(render("doctor")).not.toContain("حجز جديد")
  })

  it("offers phone and walk-in booking in the dialog's form", () => {
    const markup = renderToStaticMarkup(
      <QueryClientProvider client={new QueryClient()}>
        <BookingForm
          locale="ar"
          clinicId={CLINIC}
          staffRole="secretary"
          options={options().data}
          booking={initialBooking(NOW)}
          onChange={() => undefined}
          onBooked={() => undefined}
        />
      </QueryClientProvider>,
    )

    expect(markup).toContain(">حجز هاتفي<")
    expect(markup).toContain(">حضور مباشر<")
    expect(markup).toContain('role="combobox"')
    expect(markup).toContain('type="submit"')
    // Nothing can be booked before a patient, service, doctor and time.
    expect(markup).toMatch(/type="submit" disabled=""/)
  })

  it("shows four columns with the booked card and its next step", () => {
    const markup = render("secretary")

    for (const column of ["محجوز", "وصل", "داخل الكشف", "تمّ"]) {
      expect(markup).toContain(`aria-label="${column}"`)
    }
    expect(markup).toContain(">سجّل الوصول</button>")
  })

  it("shows no booking or transition controls to a doctor", () => {
    const markup = render("doctor")

    expect(markup).toContain(">مواعيد الاستقبال</h1>")
    expect(markup).not.toContain('type="submit"')
    expect(markup).not.toContain(">سجّل الوصول</button>")
    expect(markup).not.toContain('aria-haspopup="menu"')
    expect(markup).not.toContain("data-board-handle")
  })

  it("makes zero requests for a role without appointments:read", () => {
    const fetchMock = stubFetch(jsonResponse({}, 200))
    const client = new QueryClient()
    const markup = render("accountant", client)

    expect(markup).toContain("ليس لديك صلاحية")
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe("money on a finished card", () => {
  function done(): QueryClient {
    const client = seededClient()
    client.setQueryData(
      ["appointments", CLINIC, "day", "board", "2026-01-07", null],
      [appointment("done")],
    )
    return client
  }

  it("is looked up for billing roles only", () => {
    expect(render("secretary", done())).toContain("جارٍ تحميل المستحق")
    for (const role of ["doctor", "nurse"] as const) {
      const client = done()
      expect(render(role, client)).not.toContain("المستحق")
      expect(client.getQueryCache().findAll({ queryKey: ["billing"] })).toEqual(
        [],
      )
    }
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

describe("board moves", () => {
  it("takes the next step from the transition rules, and never ends a visit", () => {
    expect(nextColumn("booked")).toBe("arrived")
    expect(nextColumn("confirmed")).toBe("arrived")
    expect(nextColumn("arrived")).toBe("in_room")
    expect(nextColumn("in_room")).toBeNull()
    expect(nextColumn("done")).toBeNull()
    expect(columnOf("confirmed")).toBe("booked")
    expect(columnOf("cancelled")).toBeNull()
  })

  const move = { id: APPT, name: "مريض تجريبي", to: "arrived" } as const

  function queue(send = vi.fn(async () => undefined)) {
    const events = { sent: vi.fn(), failed: vi.fn(), waiting: vi.fn() }
    return {
      send,
      events,
      moves: createMoveQueue({
        send,
        onSent: events.sent,
        onFailed: events.failed,
        onWaiting: events.waiting,
      }),
    }
  }

  it("waits six seconds, and sends nothing when undone", async () => {
    vi.useFakeTimers()
    const { moves, send } = queue()

    moves.add(move)
    await vi.advanceTimersByTimeAsync(5999)
    expect(send).not.toHaveBeenCalled()
    expect(moves.undo()).toEqual(move)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(send).not.toHaveBeenCalled()

    moves.add(move)
    await vi.advanceTimersByTimeAsync(6000)
    expect(send).toHaveBeenCalledExactlyOnceWith(move, false)
    vi.useRealTimers()
  })

  it("sends the waiting move at once when another card moves", async () => {
    vi.useFakeTimers()
    const { moves, send } = queue()

    moves.add(move)
    moves.add({ ...move, id: PATIENT })
    expect(send).toHaveBeenCalledExactlyOnceWith(move, false)
    await moves.flush(true)
    expect(send).toHaveBeenLastCalledWith({ ...move, id: PATIENT }, true)
    vi.useRealTimers()
  })

  it("reports a refusal so the card can go back", async () => {
    const refusal = new ApiError(409, "CONFLICT", "errors.conflict")
    const { moves, events } = queue(
      vi.fn(async () => {
        throw refusal
      }),
    )

    moves.add(move)
    await moves.flush()

    expect(events.failed).toHaveBeenCalledExactlyOnceWith(move, refusal)
    expect(events.sent).not.toHaveBeenCalled()
  })

  it("sends the step with keepalive when the page is leaving", async () => {
    const fetchMock = stubFetch(jsonResponse({}, 200))

    await sendStatus(CLINIC, move, true)

    const init = fetchMock.mock.calls[0]?.[1]
    expect(init).toMatchObject({ method: "PATCH", keepalive: true })
    expect(JSON.parse(String(init?.body))).toEqual({
      action: "transition",
      status: "arrived",
    })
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
