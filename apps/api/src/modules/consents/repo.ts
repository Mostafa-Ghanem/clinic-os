import { auditLog } from "@clinic-os/db/schema/audit"
import { consents } from "@clinic-os/db/schema/patient-records"
import { patients } from "@clinic-os/db/schema/patients"
import type { Id, Instant } from "@clinic-os/shared/base"
import {
  type Consent,
  type ConsentCreate,
  consentSchema,
} from "@clinic-os/shared/patient-records"
import { and, desc, eq, isNull } from "drizzle-orm"
import type { TenantContext } from "../../lib/tenancy.ts"

export interface ActivePatient {
  readonly id: Id
  readonly fullName: string
  readonly birthDate: string | null
}

export interface NewConsentRow {
  readonly id: Id
  readonly patientId: Id
  readonly items: ConsentCreate["items"]
  readonly signedBy: string
  readonly guardianName: string | null
  readonly signedAt: Instant
}

export const CONSENT_AUDIT_ENTITY = "consent"

// Locks the active patient row so a concurrent change cannot slip between the age check and the insert.
export async function lockActivePatient(
  scope: TenantContext,
  patientId: Id,
): Promise<ActivePatient | undefined> {
  const rows = await scope.orm
    .select({
      id: patients.id,
      fullName: patients.fullName,
      birthDate: patients.birthDate,
    })
    .from(patients)
    .where(
      and(
        eq(patients.clinicId, scope.clinicId),
        eq(patients.id, patientId),
        isNull(patients.deletedAt),
      ),
    )
    .for("share")
  return rows[0]
}

export async function listConsents(
  scope: TenantContext,
  patientId: Id,
  page: number,
  pageSize: number,
): Promise<{ readonly total: number; readonly rows: Consent[] }> {
  const where = and(
    eq(consents.clinicId, scope.clinicId),
    eq(consents.patientId, patientId),
    isNull(consents.deletedAt),
  )
  const rows = await scope.orm
    .select()
    .from(consents)
    .where(where)
    .orderBy(desc(consents.signedAt), desc(consents.id))
    .limit(pageSize)
    .offset((page - 1) * pageSize)
  const total = await scope.orm.$count(consents, where)
  return { total, rows: rows.map((row) => toConsent(row)) }
}

export async function findConsent(
  scope: TenantContext,
  patientId: Id,
  consentId: Id,
): Promise<Consent | undefined> {
  const rows = await scope.orm
    .select()
    .from(consents)
    .where(
      and(
        eq(consents.clinicId, scope.clinicId),
        eq(consents.patientId, patientId),
        eq(consents.id, consentId),
        isNull(consents.deletedAt),
      ),
    )
    .limit(1)
  const [row] = rows
  return row === undefined ? undefined : toConsent(row)
}

export async function insertConsent(
  scope: TenantContext,
  row: NewConsentRow,
): Promise<void> {
  await scope.orm.insert(consents).values({
    id: row.id,
    clinicId: scope.clinicId,
    createdAt: row.signedAt,
    updatedAt: row.signedAt,
    patientId: row.patientId,
    version: 1,
    itemsJson: [...row.items],
    signedBy: row.signedBy,
    guardianName: row.guardianName,
    signedAt: row.signedAt,
    fileId: null,
  })
}

// Audit holds only the version, never the items or names.
export async function insertConsentAudit(
  scope: TenantContext,
  row: { readonly id: Id; readonly entityId: Id; readonly createdAt: Instant },
): Promise<void> {
  await scope.orm.insert(auditLog).values({
    id: row.id,
    clinicId: scope.clinicId,
    actorId: scope.userId,
    entity: CONSENT_AUDIT_ENTITY,
    entityId: row.entityId,
    action: "create",
    diffJson: { version: 1 },
    createdAt: row.createdAt,
    ip: null,
  })
}

function toConsent(row: typeof consents.$inferSelect): Consent {
  return consentSchema.parse({
    id: row.id,
    patientId: row.patientId,
    version: row.version,
    items: row.itemsJson,
    signedBy: row.signedBy,
    guardianName: row.guardianName,
    signedAt: new Date(row.signedAt).toISOString(),
    fileId: row.fileId,
  })
}
