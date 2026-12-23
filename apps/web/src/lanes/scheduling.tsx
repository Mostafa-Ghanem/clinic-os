import type { Locale } from "@clinic-os/i18n"
import type { Role } from "@clinic-os/shared/permissions"
import type { AnyRoute } from "@tanstack/react-router"

export type LaneLink = {
  shell: "app" | "reception"
  href: string
  label: string
}

export type LaneMembership = {
  clinicId: string
  role: Role
}

// Empty slot for the Scheduling lane. Its final registration packet fills in the
// routes and links, and router.tsx composes both functions without edits.
export function buildSchedulingRoutes(_root: AnyRoute): readonly AnyRoute[] {
  return []
}

export function laneNav(
  _locale: Locale,
  _membership: LaneMembership,
): readonly LaneLink[] {
  return []
}
