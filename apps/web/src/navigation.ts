import type { Role } from "@clinic-os/shared/permissions"
import type { IconName } from "@clinic-os/ui/icons"
import { createContext } from "react"

export type StaffShell = "app" | "reception"

// Each lane file returns its own links from laneNav; this is the shared shape.
export type LaneLink = {
  readonly shell: StaffShell
  readonly href: string
  readonly label: string
  // Shorter name for the app bar and the phone bottom bar.
  readonly tab?: string | undefined
  readonly icon: IconName
  // Daily sections sit in the bar. Management opens from the sections page.
  readonly group: "daily" | "manage"
  readonly order: number
}

export type LaneMembership = {
  readonly clinicId: string
  readonly role: Role
}

export type Navigation = {
  readonly pathname: string
  readonly linksFor: (membership: LaneMembership) => readonly LaneLink[]
}

// The router fills this in, so the frame never imports the lanes it frames.
export const NavigationContext = createContext<Navigation>({
  pathname: "",
  linksFor: () => [],
})

export function clinicInPath(pathname: string): string | null {
  return /\/clinics\/([^/]+)/.exec(pathname)?.[1] ?? null
}

// Some sections exist under both addresses. Staff stay in the one they are in.
export function shellFor(pathname: string, role: Role): StaffShell {
  if (pathname.startsWith("/reception")) return "reception"
  if (pathname.startsWith("/app/")) return "app"
  return role === "owner" || role === "doctor" || role === "nurse"
    ? "app"
    : "reception"
}

export function sectionLinks(
  links: readonly LaneLink[],
  shell: StaffShell,
): readonly LaneLink[] {
  const section = (link: LaneLink) => link.href.replace(`/${link.shell}/`, "/")
  const preferred = new Set(
    links.filter((link) => link.shell === shell).map(section),
  )
  return links
    .filter((link) => link.shell === shell || !preferred.has(section(link)))
    .toSorted((a, b) => a.order - b.order)
}

export function isCurrent(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`)
}
