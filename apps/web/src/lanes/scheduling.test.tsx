import { createRootRoute, createRouter } from "@tanstack/react-router"
import { describe, expect, it } from "vitest"
import {
  buildSchedulingRoutes,
  laneNav,
  SCHEDULING_PATHS,
} from "./scheduling.tsx"

const CLINIC = "0195f2a0-6c1d-7a00-8000-0000000000c1"
const OTHER = "0195f2a0-6c1d-7a00-8000-0000000000c2"

describe("scheduling lane routes", () => {
  it("registers the four scheduling screens under their final paths", () => {
    const root = createRootRoute()
    const routes = buildSchedulingRoutes(root)
    const router = createRouter({ routeTree: root.addChildren(routes) })
    const concrete = {
      [SCHEDULING_PATHS.doctorHome]: "/app/clinics/c1/home",
      [SCHEDULING_PATHS.doctorCalendar]: "/app/clinics/c1/calendar",
      [SCHEDULING_PATHS.reception]: "/reception/clinics/c1/appointments",
      [SCHEDULING_PATHS.waitingRoom]: "/reception/clinics/c1/waiting-room",
    }
    for (const [routeId, url] of Object.entries(concrete)) {
      const matches = router.matchRoutes(url)
      expect(matches.map((match) => match.routeId)).toContain(routeId)
    }
  })
})

describe("scheduling lane navigation", () => {
  it("links the owner once per screen for an authorized clinic", () => {
    const links = laneNav("ar", { clinicId: CLINIC, role: "owner" })
    const hrefs = links.map((link) => link.href)
    expect(new Set(hrefs).size).toBe(hrefs.length)
    expect(hrefs).toEqual([
      `/app/clinics/${CLINIC}/home`,
      `/app/clinics/${CLINIC}/calendar`,
      `/reception/clinics/${CLINIC}/appointments`,
      `/reception/clinics/${CLINIC}/waiting-room`,
    ])
    expect(links.filter((link) => link.shell === "app")).toHaveLength(2)
    expect(links.filter((link) => link.shell === "reception")).toHaveLength(2)
  })

  it("links the doctor only to doctor screens", () => {
    const links = laneNav("en", { clinicId: CLINIC, role: "doctor" })
    expect(links.filter((link) => link.shell === "app")).toHaveLength(2)
    expect(links.map((link) => link.href)).toContain(
      `/app/clinics/${CLINIC}/calendar`,
    )
  })

  it("never links to another clinic's screens", () => {
    const links = laneNav("ar", { clinicId: CLINIC, role: "owner" })
    expect(links.some((link) => link.href.includes(OTHER))).toBe(false)
  })
})
