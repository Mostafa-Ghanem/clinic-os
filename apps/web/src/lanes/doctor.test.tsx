import { cairoDate } from "@clinic-os/shared/free-slots"
import { createRootRoute, createRouter } from "@tanstack/react-router"
import { describe, expect, it } from "vitest"
import { dayKey } from "../features/scheduling/doctor-day.tsx"
import {
  APP_CLINIC,
  hrefsOf,
  renderApp,
  routeExists,
  signedInClient,
} from "../test-app.tsx"
import { buildDoctorRoutes, DOCTOR_PATHS, laneNav } from "./doctor.tsx"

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
    ["appointments", APP_CLINIC, "home", today, PROVIDER],
    [row],
  )
  client.setQueryData(
    dayKey(APP_CLINIC, {
      date: today,
      branchId: null,
      page: 1,
      providerId: PROVIDER,
    }),
    { data: [row], page: 1, pageSize: 20, total: 1 },
  )
  return client
}

describe("doctor lane routes", () => {
  it("registers the two doctor screens under their final paths", () => {
    const root = createRootRoute()
    const router = createRouter({
      routeTree: root.addChildren(buildDoctorRoutes(root)),
    })
    for (const [path, url] of [
      [DOCTOR_PATHS.home, "/app/clinics/c1/home"],
      [DOCTOR_PATHS.calendar, "/app/clinics/c1/calendar"],
    ] as const) {
      expect(router.matchRoutes(url).map((match) => match.routeId)).toContain(
        path,
      )
    }
  })

  it.each(["home", "calendar"])(
    "%s opens the patient and has no dead link",
    async (page) => {
      const hrefs = hrefsOf(
        await renderApp(`/app/clinics/${APP_CLINIC}/${page}`, seededClient()),
      )
      expect(hrefs).toContain(`/app/patients/${PATIENT}`)
      expect(hrefs.filter((href) => !routeExists(href))).toEqual([])
    },
  )
})

describe("doctor lane navigation", () => {
  it("links the doctor's screens, first for a doctor and last for the front desk", () => {
    const links = laneNav("en", { clinicId: APP_CLINIC, role: "doctor" })
    expect(links.map((link) => link.href)).toEqual([
      `/app/clinics/${APP_CLINIC}/home`,
      `/app/clinics/${APP_CLINIC}/calendar`,
    ])
    expect(links.every((link) => link.shell === "app")).toBe(true)
    const desk = laneNav("en", { clinicId: APP_CLINIC, role: "secretary" })
    expect(links[0]?.order).toBe(1)
    expect(desk[0]?.order).toBeGreaterThan(5)
    expect(laneNav("en", { clinicId: APP_CLINIC, role: "accountant" })).toEqual(
      [],
    )
  })

  it("never links to another clinic's screens", () => {
    const links = laneNav("ar", { clinicId: APP_CLINIC, role: "owner" })
    expect(links.some((link) => link.href.includes(OTHER))).toBe(false)
  })
})
