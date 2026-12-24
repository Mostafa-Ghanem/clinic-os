import type {
  Appointment,
  AppointmentBookingOptions,
} from "@clinic-os/shared/appointments"
import type { Role } from "@clinic-os/shared/permissions"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, describe, expect, it, vi } from "vitest"
import { ApiError } from "../../lib/client.ts"
import { patchAppointment } from "./api.ts"
import { cardActions } from "./reception/day-board.tsx"
import { hasMoreMatches, ReceptionAppointments } from "./reception.tsx"
import {
  canOfferReschedule,
  notesPatch,
  rescheduleErrorKey,
  reschedulePatch,
  rescheduleT,
  slotScopeFor,
} from "./reschedule.tsx"

const CLINIC = "0195f2a0-6c1d-7a00-8000-0000000000c1"
const SELF = "0195f2a0-6c1d-7a00-8000-0000000000a1"
const BRANCH = "0195f2a0-6c1d-7a00-8000-0000000000b1"
const SERVICE = "0195f2a0-6c1d-7a00-8000-0000000000d1"
const ROOM = "0195f2a0-6c1d-7a00-8000-0000000000b9"
const PATIENT = "0195f2a0-6c1d-7a00-8000-0000000000e1"
const APPT = "0195f2a0-6c1d-7a00-8000-0000000000f1"
const NOW = "2026-01-07T07:00:00.000Z"
const SLOT_START = "2026-01-07T07:00:00.000Z"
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
      services: [{ id: SERVICE, nameAr: "كشف", nameEn: null, durationMin: 30 }],
      rooms: [],
    },
  }
}

function appointment(status: Appointment["status"]): Appointment {
  return {
    id: APPT,
    patientId: PATIENT,
    patientName: "مريض تجريبي",
    providerId: SELF,
    branchId: BRANCH,
    serviceId: SERVICE,
    roomId: null,
    startsAt: SLOT_START,
    endsAt: SLOT_END,
    status,
    source: "phone",
    bookingCode: SYNTHETIC_CODE,
    notes: null,
    createdAt: NOW,
    updatedAt: NOW,
  }
}

function renderReception(role: Role, status: Appointment["status"]): string {
  const client = new QueryClient()
  client.setQueryData(["appointments", CLINIC, "options"], options())
  client.setQueryData(
    ["appointments", CLINIC, "day", "board", "2026-01-07", null],
    [appointment(status)],
  )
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

describe("reschedule and notes offers", () => {
  // Both now sit in the card's menu, which the server renders closed.
  it("offers the card menu to a secretary and no menu to a doctor", () => {
    expect(renderReception("secretary", "booked")).toContain(
      'aria-haspopup="menu"',
    )
    const doctor = renderReception("doctor", "booked")
    expect(doctor).not.toContain('aria-haspopup="menu"')
    expect(doctor).not.toContain("تغيير الموعد")
    expect(doctor).not.toContain("ملاحظات الموعد")
  })

  it("lists change time on a booked card and only notes once arrived", () => {
    expect(cardActions("booked", [])).toEqual(["reschedule", "notes"])
    expect(cardActions("arrived", [])).toEqual(["notes"])
    expect(cardActions("confirmed", [], true)).toContain("previsit")
    expect(cardActions("arrived", [], true)).not.toContain("previsit")
  })

  it("allows reschedule only for booked and confirmed", () => {
    expect(canOfferReschedule({ status: "booked" })).toBe(true)
    expect(canOfferReschedule({ status: "confirmed" })).toBe(true)
    expect(canOfferReschedule({ status: "arrived" })).toBe(false)
    expect(canOfferReschedule({ status: "cancelled" })).toBe(false)
  })
})

describe("reschedule request", () => {
  it("keeps doctor, branch, service and room in the slot scope", () => {
    const scope = slotScopeFor(
      { ...appointment("booked"), roomId: ROOM },
      "2026-01-08",
    )
    expect(scope).toEqual({
      date: "2026-01-08",
      branchId: BRANCH,
      providerId: SELF,
      serviceId: SERVICE,
      roomId: ROOM,
    })
  })

  it("rejects an invalid date for the slot scope", () => {
    expect(slotScopeFor(appointment("booked"), "2026-13-40")).toBeNull()
  })

  it("sends Jan 8 09:00 Cairo as one reschedule patch with full UTC milliseconds", async () => {
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        jsonResponse({ data: appointment("booked") }, 200),
    )
    vi.stubGlobal("fetch", fetchMock)

    await patchAppointment(
      CLINIC,
      APPT,
      reschedulePatch("2026-01-08T07:00:00.000Z"),
    )

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const init = fetchMock.mock.calls[0]?.[1]
    expect(init?.method).toBe("PATCH")
    expect(JSON.parse(String(init?.body))).toEqual({
      action: "reschedule",
      startsAt: "2026-01-08T07:00:00.000Z",
    })
  })

  it("maps a 409 ApiError to its localized message key", () => {
    const error = new ApiError(409, "CONFLICT", "errors.conflict")
    expect(error.status).toBe(409)
    expect(rescheduleErrorKey(error)).toBe("errors.conflict")
  })
})

describe("notes request", () => {
  it("sends trimmed text", () => {
    expect(notesPatch("  تحويل للأشعة  ")).toEqual({
      action: "notes",
      notes: "تحويل للأشعة",
    })
  })

  it("sends null when the text is cleared", () => {
    expect(notesPatch("")).toEqual({ action: "notes", notes: null })
    expect(notesPatch("   ")).toEqual({ action: "notes", notes: null })
  })
})

describe("patient search overflow", () => {
  it("notices when the server has more matches than the page shows", () => {
    expect(hasMoreMatches(21, 20)).toBe(true)
    expect(hasMoreMatches(20, 20)).toBe(false)
    expect(hasMoreMatches(0, 0)).toBe(false)
  })

  it("has the Arabic and English notice text", () => {
    expect(rescheduleT("ar", "moreMatches")).toContain("أكثر")
    expect(rescheduleT("en", "moreMatches")).toContain("more matches")
  })
})
