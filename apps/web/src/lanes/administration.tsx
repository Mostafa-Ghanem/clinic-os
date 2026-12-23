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

export function buildAdministrationRoutes(
  _root: AnyRoute,
): readonly AnyRoute[] {
  return []
}

export function laneNav(
  _locale: Locale,
  _membership: LaneMembership,
): readonly LaneLink[] {
  return []
}
