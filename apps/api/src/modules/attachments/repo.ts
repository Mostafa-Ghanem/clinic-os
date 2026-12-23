import { auditLog } from "@clinic-os/db/schema/audit"
import { attachments } from "@clinic-os/db/schema/patient-records"
import { patients } from "@clinic-os/db/schema/patients"
import type { Id, Instant } from "@clinic-os/shared/base"
import type {
  AttachmentKind,
  AttachmentMime,
} from "@clinic-os/shared/patient-records"
import { and, desc, eq, isNull, sql } from "drizzle-orm"
import type { TenantContext } from "../../lib/tenancy.ts"

export interface AttachmentRecord {
  readonly id: Id
  readonly kind: AttachmentKind
  readonly mime: string
  readonly size: number
  readonly createdAt: Instant
  readonly storageKey: string
}

export interface NewAttachmentRow {
  readonly id: Id
  readonly patientId: Id
  readonly kind: AttachmentKind
  readonly mime: AttachmentMime
  readonly size: number
  readonly storageKey: string
  readonly createdAt: Instant
}

export interface AttachmentAuditRow {
  readonly id: Id
  readonly entityId: Id
  readonly action: "create"
  readonly diffJson: Record<string, unknown>
  readonly createdAt: Instant
}

export interface AttachmentPagination {
  readonly page: number
  readonly pageSize: number
}

// Timestamps are rendered as UTC ISO text in SQL, matching the DTO format.
const CREATED_AT_UTC = sql<string>`to_char(${attachments.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`

const RECORD_COLUMNS = {
  id: attachments.id,
  kind: attachments.kind,
  mime: attachments.mime,
  size: attachments.size,
  storageKey: attachments.storageKey,
  createdAt: CREATED_AT_UTC,
}

export async function findActivePatientId(
  scope: TenantContext,
  patientId: Id,
): Promise<boolean> {
  const rows = await scope.orm
    .select({ id: patients.id })
    .from(patients)
    .where(
      and(
        eq(patients.clinicId, scope.clinicId),
        eq(patients.id, patientId),
        isNull(patients.deletedAt),
      ),
    )
    .limit(1)
  return rows.length === 1
}

// Same predicate as findActivePatientId, plus a share lock on the patient row:
// a concurrent soft delete waits until the caller's transaction commits.
export async function lockActivePatientId(
  scope: TenantContext,
  patientId: Id,
): Promise<boolean> {
  const rows = await scope.orm
    .select({ id: patients.id })
    .from(patients)
    .where(
      and(
        eq(patients.clinicId, scope.clinicId),
        eq(patients.id, patientId),
        isNull(patients.deletedAt),
      ),
    )
    .limit(1)
    .for("share")
  return rows.length === 1
}

export async function insertAttachment(
  scope: TenantContext,
  row: NewAttachmentRow,
): Promise<void> {
  await scope.orm.insert(attachments).values({
    id: row.id,
    clinicId: scope.clinicId,
    patientId: row.patientId,
    visitId: null,
    kind: row.kind,
    mime: row.mime,
    size: row.size,
    storageKey: row.storageKey,
    createdAt: row.createdAt,
    updatedAt: row.createdAt,
  })
}

export async function insertAttachmentAudit(
  scope: TenantContext,
  row: AttachmentAuditRow,
): Promise<void> {
  await scope.orm.insert(auditLog).values({
    id: row.id,
    clinicId: scope.clinicId,
    actorId: scope.userId,
    entity: "attachment",
    entityId: row.entityId,
    action: row.action,
    diffJson: row.diffJson,
    createdAt: row.createdAt,
    ip: null,
  })
}

// Every read filters by clinic, patient and an active row, so a key or id
// from another patient or clinic never resolves.
export async function findAttachment(
  scope: TenantContext,
  patientId: Id,
  id: Id,
): Promise<AttachmentRecord | undefined> {
  const [row] = await scope.orm
    .select(RECORD_COLUMNS)
    .from(attachments)
    .where(
      and(
        eq(attachments.clinicId, scope.clinicId),
        eq(attachments.patientId, patientId),
        eq(attachments.id, id),
        isNull(attachments.deletedAt),
      ),
    )
    .limit(1)
  return row
}

export async function countAttachments(
  scope: TenantContext,
  patientId: Id,
): Promise<number> {
  const [row] = await scope.orm
    .select({ total: sql<number>`count(*)::int` })
    .from(attachments)
    .where(
      and(
        eq(attachments.clinicId, scope.clinicId),
        eq(attachments.patientId, patientId),
        isNull(attachments.deletedAt),
      ),
    )
  return row?.total ?? 0
}

export async function listAttachments(
  scope: TenantContext,
  patientId: Id,
  pagination: AttachmentPagination,
): Promise<AttachmentRecord[]> {
  return scope.orm
    .select(RECORD_COLUMNS)
    .from(attachments)
    .where(
      and(
        eq(attachments.clinicId, scope.clinicId),
        eq(attachments.patientId, patientId),
        isNull(attachments.deletedAt),
      ),
    )
    .orderBy(desc(attachments.createdAt), desc(attachments.id))
    .limit(pagination.pageSize)
    .offset((pagination.page - 1) * pagination.pageSize)
}
