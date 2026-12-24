import { cairoDate } from "@clinic-os/shared/free-slots"
import { createRootRoute, createRouter } from "@tanstack/react-router"
import { describe, expect, it } from "vitest"
import { cardActions } from "../features/scheduling/reception/day-board.tsx"
import { receptionDayKey } from "../features/scheduling/reception.tsx"
import {
  APP_CLINIC,
  hrefsOf,
  renderApp,
  routeExists,
  signedInClient,
} from "../test-app.tsx"
import {
  buildSchedulingRoutes,
  laneNav,
  SCHEDULING_PATHS,
} from "./scheduling.tsx"

const OTHER = "0195f2a0-6c1d-7a00-8000-0000000000c2"
const PATIENT = "018f0f0f-0000-7000-8000-00000000a001"
const PROVIDER = "018f0f0f-0000-7000-8000-00000000a002"
const today = cairoDate(new Date().toISOString())

function seededClient() {
  const client = signedInClient("owner")
  const row = {
    id: "018f0f0f-0000-7000-8000-00000000a003",
    patientId: PATIENT,
    patientName: "مريض تجريبي",
    providerId: PROVIDER,
    startsAt: "2099-01-01T08:00:00.000Z",
    endsAt: "2099-01-01T08:30:00.000Z",
    status: "booked",
    bookingCode: "ABCD0123EF45",
  }
  client.setQueryData(["appointments", APP_CLINIC, "options"], {
    data: {
      branches: [],
      providers: [{ id: PROVIDER, name: "د. تجريبي", isSelf: true }],
      services: [],
      rooms: [],
    },
  })
  client.setQueryData(
    receptionDayKey(APP_CLINIC, { date: today, branchId: null }),
    [row],
  )
  return client
}

describe("scheduling lane routes", () => {
  it("registers the three reception screens under their final paths", () => {
    const root = createRootRoute()
    const router = createRouter({
      routeTree: root.addChildren(buildSchedulingRoutes(root)),
    })
    for (const [path, url] of [
      [SCHEDULING_PATHS.reception, "/reception/clinics/c1/appointments"],
      [SCHEDULING_PATHS.waitingRoom, "/reception/clinics/c1/waiting-room"],
      [SCHEDULING_PATHS.waitlist, "/reception/clinics/c1/waitlist"],
    ] as const) {
      expect(router.matchRoutes(url).map((match) => match.routeId)).toContain(
        path,
      )
    }
  })

  it("opens the patient from the appointments and has no dead link", async () => {
    const hrefs = hrefsOf(
      await renderApp(
        `/reception/clinics/${APP_CLINIC}/appointments`,
        seededClient(),
      ),
    )
    expect(hrefs).toContain(`/reception/patients/${PATIENT}`)
    expect(hrefs.filter((href) => !routeExists(href))).toEqual([])
  })

  it("names card buttons as actions and keeps cancel out of reach", async () => {
    const markup = await renderApp(
      `/reception/clinics/${APP_CLINIC}/appointments`,
      seededClient(),
    )
    expect(markup).toContain(">سجّل الوصول</button>")
    // Confirm and cancel sit in the card's menu; cancel then asks again.
    expect(markup).toContain('aria-haspopup="menu"')
    expect(markup).not.toContain("إلغاء الموعد")
    expect(cardActions("booked", ["confirmed", "cancelled"])).toEqual([
      "confirm",
      "reschedule",
      "notes",
      "cancel",
    ])
    expect(markup.match(/<h1[ >]/g)).toHaveLength(1)
  })
})

describe("scheduling lane navigation", () => {
  it("links reception screens once each for an authorized clinic", () => {
    const links = laneNav("ar", { clinicId: APP_CLINIC, role: "owner" })
    expect(links.map((link) => link.href)).toEqual([
      `/reception/clinics/${APP_CLINIC}/appointments`,
      `/reception/clinics/${APP_CLINIC}/waiting-room`,
      `/reception/clinics/${APP_CLINIC}/waitlist`,
    ])
    expect(links.every((link) => link.shell === "reception")).toBe(true)
  })

  it("never links to another clinic's screens", () => {
    const links = laneNav("ar", { clinicId: APP_CLINIC, role: "owner" })
    expect(links.some((link) => link.href.includes(OTHER))).toBe(false)
  })
})
