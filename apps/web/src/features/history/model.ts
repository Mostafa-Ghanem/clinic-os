import { hasPermission } from "@clinic-os/shared/permissions"
import type { StaffMembership } from "../../clinic-session.tsx"
import { canReadAttachments } from "../patients/attachments.tsx"
import { canReadConsents } from "../patients/consents.tsx"
import { canAccessPrescription } from "../prescriptions/editor.tsx"
import { visitViewForMembership } from "../visits/page.tsx"

export const HISTORY_KINDS = [
  "visits",
  "prescriptions",
  "files",
  "consents",
  "payments",
] as const
export type HistoryKind = (typeof HISTORY_KINDS)[number]

// What this membership may read. Anything left out is never requested, so no
// request is sent that the server would refuse. Doctors do not see payments.
export function historyKinds(
  membership: StaffMembership | null,
  clinicId: string,
): readonly HistoryKind[] {
  if (membership === null || membership.clinicId !== clinicId) return []
  const allowed: Readonly<Record<HistoryKind, boolean>> = {
    visits: visitViewForMembership(membership, clinicId) !== null,
    prescriptions: canAccessPrescription(membership, clinicId),
    files: canReadAttachments(membership, clinicId),
    consents: canReadConsents(membership, clinicId),
    payments:
      membership.role !== "doctor" &&
      hasPermission(membership.role, "billing:read"),
  }
  return HISTORY_KINDS.filter((kind) => allowed[kind])
}

export type Dated = { readonly id: string; readonly at: string }

export type SourcePage<T extends Dated> = {
  readonly entries: readonly T[]
  readonly hasMore: boolean
}

// Newest first across sources. A source with older pages still to load sets a
// floor: showing anything older than its last loaded entry could skip one of
// its own, so those rows wait for the "older" button.
export function mergeHistory<T extends Dated>(
  sources: readonly SourcePage<T>[],
): { readonly entries: readonly T[]; readonly hasMore: boolean } {
  const time = (entry: Dated) => Date.parse(entry.at)
  const floors = sources
    .filter((source) => source.hasMore && source.entries.length > 0)
    .map((source) => Math.min(...source.entries.map(time)))
  const floor = floors.length === 0 ? null : Math.max(...floors)
  const entries = sources
    .flatMap((source) => source.entries)
    .filter((entry) => floor === null || time(entry) >= floor)
    .sort((a, b) => time(b) - time(a) || a.id.localeCompare(b.id))
  return { entries, hasMore: sources.some((source) => source.hasMore) }
}
