import type { Appointment } from "@clinic-os/shared/appointments"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  appointmentForVisit,
  appointmentKey,
  startVisit,
  VisitAppointment,
} from "./appointment.tsx"

const CLINIC = "0195f2a0-6c1d-7a00-8000-0000000000c1"
const PATIENT = "0195f2a0-6c1d-7a00-8000-0000000000e1"
const DOCTOR = "0195f2a0-6c1d-7a00-8000-0000000000a1"
const OTHER = "0195f2a0-6c1d-7a00-8000-0000000000a2"

function row(
  id: string,
  status: Appointment["status"],
  startsAt = "2026-12-24T08:00:00.000Z",
  providerId = DOCTOR,
): Appointment {
  return {
    id,
    patientId: PATIENT,
    patientName: "مريض تجريبي",
    providerId,
    branchId: OTHER,
    serviceId: OTHER,
    roomId: null,
    startsAt,
    endsAt: "2026-12-24T09:00:00.000Z",
    status,
    source: "walk_in",
    bookingCode: "ABCD0123EF45",
    notes: null,
    createdAt: startsAt,
    updatedAt: startsAt,
  }
}

afterEach(() => vi.unstubAllGlobals())

describe("the appointment behind a new visit", () => {
  it("prefers the patient in the room, then arrived, then just finished", () => {
    const rows = [
      row("done", "done"),
      row("arrived", "arrived"),
      row("room", "in_room", "2026-12-24T08:30:00.000Z"),
      row("booked", "booked"),
    ]
    const pick = (linked: string[], provider: string | null = DOCTOR) =>
      appointmentForVisit(
        rows,
        linked.map((appointmentId) => ({ appointmentId })),
        provider,
      )?.id
    expect(pick([])).toBe("room")
    expect(pick(["room"])).toBe("arrived")
    expect(pick(["room", "arrived"])).toBe("done")
    // A booked patient has not come in, so nothing is left to link.
    expect(pick(["room", "arrived", "done"])).toBeUndefined()
    expect(pick([], OTHER)).toBeUndefined()
    expect(pick([], null)).toBe("room")
  })

  it("saves no visit when the day cannot be read", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response("{}", { status: 500 }))
    vi.stubGlobal("fetch", fetchMock)
    await expect(startVisit(CLINIC, PATIENT, DOCTOR)).rejects.toThrow()
    expect(
      fetchMock.mock.calls.filter(([, init]) => init?.method === "POST"),
    ).toEqual([])
  })

  it("offers to end only a visit in progress, and only to its editor", () => {
    const markup = (status: Appointment["status"], editable: boolean) => {
      const client = new QueryClient()
      client.setQueryData(appointmentKey(CLINIC, "a"), row("a", status))
      return renderToStaticMarkup(
        <QueryClientProvider client={client}>
          <VisitAppointment
            locale="ar"
            clinicId={CLINIC}
            appointmentId="a"
            editable={editable}
          />
        </QueryClientProvider>,
      )
    }
    expect(markup("in_room", true)).toContain("إنهاء الكشف</button>")
    expect(markup("in_room", false)).not.toContain("<button")
    expect(markup("done", true)).not.toContain("<button")
  })
})
