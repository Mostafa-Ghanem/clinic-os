import type { Locale } from "@clinic-os/i18n"
import type { AnyRoute } from "@tanstack/react-router"
import type { StaffMembership } from "../clinic-session.tsx"

export type LaneLink = {
  readonly shell: "app" | "reception"
  readonly href: string
  readonly label: string
}

export type LaneMembership = Pick<StaffMembership, "clinicId" | "role">

// Empty slot for the reference services lane. T0-14f fills in the route and
// the services:read link, and T1-04b composes both functions.
export function buildReferenceRoutes(_root: AnyRoute): readonly AnyRoute[] {
  return []
}

export function laneNav(
  _locale: Locale,
  _membership: LaneMembership,
): readonly LaneLink[] {
  return []
}
