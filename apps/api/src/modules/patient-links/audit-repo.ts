import { type AuditAction, auditLog } from "@clinic-os/db/schema/audit"
import type { Id, Instant } from "@clinic-os/shared/base"
import type { PublishedClinicContext } from "../booking/scope.ts"

export interface LinkAuditRow {
  readonly id: Id
  // Null for actions taken by a patient or the system.
  readonly actorId: Id | null
  readonly entity: "previsit_form" | "waitlist_entry"
  readonly entityId: Id
  readonly action: AuditAction
  readonly diffJson: Record<string, unknown>
  readonly createdAt: Instant
}

export async function insertLinkAudit(
  scope: PublishedClinicContext,
  row: LinkAuditRow,
): Promise<void> {
  await scope.orm.insert(auditLog).values({ ...row, clinicId: scope.clinicId })
}

export function toInstant(value: string): Instant {
  const normalized = value.replace(" ", "T").replace(/([+-][0-9]{2})$/, "$1:00")
  return new Date(normalized).toISOString()
}
