import { auditLog } from "@clinic-os/db/schema/audit"
import {
  allergies,
  conditions,
  icd10Codes,
} from "@clinic-os/db/schema/patient-records"
import { patients } from "@clinic-os/db/schema/patients"
import type { Id, Instant } from "@clinic-os/shared/base"
import {
  type Allergy,
  type AllergyStatusValue,
  allergySchema,
  type Condition,
  type ConditionStatus,
  conditionSchema,
} from "@clinic-os/shared/patient-records"
import { and, desc, eq, isNull } from "drizzle-orm"
import type { TenantContext } from "../../lib/tenancy.ts"

export interface LockedPatient {
  readonly id: Id
  readonly allergyStatus: AllergyStatusValue
}

export interface AuditRow {
  readonly id: Id
  readonly entity: "allergy" | "condition" | "patient"
  readonly entityId: Id
  readonly action: "create" | "update" | "delete" | "status_change"
  readonly fields: readonly string[]
  readonly createdAt: Instant
}

// First statement of every write: locks the live patient row so allergy and condition changes serialize.
export async function lockPatientForWrite(
  scope: TenantContext,
  patientId: Id,
): Promise<LockedPatient | undefined> {
  const rows = await scope.orm
    .select({ id: patients.id, allergyStatus: patients.allergyStatus })
    .from(patients)
    .where(
      and(
        eq(patients.clinicId, scope.clinicId),
        eq(patients.id, patientId),
        isNull(patients.deletedAt),
      ),
    )
    .for("no key update")
  return rows[0]
}

export async function readAllergyStatus(
  scope: TenantContext,
  patientId: Id,
): Promise<AllergyStatusValue | undefined> {
  const rows = await scope.orm
    .select({ allergyStatus: patients.allergyStatus })
    .from(patients)
    .where(
      and(
        eq(patients.clinicId, scope.clinicId),
        eq(patients.id, patientId),
        isNull(patients.deletedAt),
      ),
    )
    .limit(1)
  return rows[0]?.allergyStatus
}

export async function setAllergyStatus(
  scope: TenantContext,
  patientId: Id,
  status: AllergyStatusValue,
  at: Instant,
): Promise<void> {
  await scope.orm
    .update(patients)
    .set({ allergyStatus: status, updatedAt: at })
    .where(
      and(eq(patients.clinicId, scope.clinicId), eq(patients.id, patientId)),
    )
}

export async function listActiveAllergies(
  scope: TenantContext,
  patientId: Id,
): Promise<Allergy[]> {
  const rows = await scope.orm
    .select()
    .from(allergies)
    .where(activeAllergyWhere(scope, patientId))
    .orderBy(desc(allergies.createdAt), desc(allergies.id))
  return rows.map((row) =>
    allergySchema.parse({
      id: row.id,
      substanceText: row.substanceText,
      substanceCode: row.substanceCode,
      reaction: row.reaction,
      severity: row.severity,
      createdAt: new Date(row.createdAt).toISOString(),
    }),
  )
}

export async function countActiveAllergies(
  scope: TenantContext,
  patientId: Id,
): Promise<number> {
  return scope.orm.$count(allergies, activeAllergyWhere(scope, patientId))
}

export async function findActiveAllergy(
  scope: TenantContext,
  patientId: Id,
  allergyId: Id,
): Promise<boolean> {
  const rows = await scope.orm
    .select({ id: allergies.id })
    .from(allergies)
    .where(
      and(activeAllergyWhere(scope, patientId), eq(allergies.id, allergyId)),
    )
    .limit(1)
  return rows.length > 0
}

export async function insertAllergy(
  scope: TenantContext,
  row: {
    readonly id: Id
    readonly patientId: Id
    readonly substanceText: string
    readonly substanceCode: string | null
    readonly reaction: string | null
    readonly severity: Allergy["severity"]
    readonly at: Instant
  },
): Promise<void> {
  await scope.orm.insert(allergies).values({
    id: row.id,
    clinicId: scope.clinicId,
    patientId: row.patientId,
    createdAt: row.at,
    updatedAt: row.at,
    substanceText: row.substanceText,
    substanceCode: row.substanceCode,
    reaction: row.reaction,
    severity: row.severity,
  })
}

export async function softDeleteAllergy(
  scope: TenantContext,
  patientId: Id,
  allergyId: Id,
  at: Instant,
): Promise<void> {
  await scope.orm
    .update(allergies)
    .set({ deletedAt: at, updatedAt: at })
    .where(
      and(activeAllergyWhere(scope, patientId), eq(allergies.id, allergyId)),
    )
}

export async function listActiveConditions(
  scope: TenantContext,
  patientId: Id,
): Promise<Condition[]> {
  const rows = await scope.orm
    .select()
    .from(conditions)
    .where(activeConditionWhere(scope, patientId))
    .orderBy(desc(conditions.createdAt), desc(conditions.id))
  return rows.map((row) => toCondition(row))
}

export async function countActiveConditions(
  scope: TenantContext,
  patientId: Id,
): Promise<number> {
  return scope.orm.$count(conditions, activeConditionWhere(scope, patientId))
}

export async function findActiveCondition(
  scope: TenantContext,
  patientId: Id,
  conditionId: Id,
): Promise<Condition | undefined> {
  const rows = await scope.orm
    .select()
    .from(conditions)
    .where(
      and(
        activeConditionWhere(scope, patientId),
        eq(conditions.id, conditionId),
      ),
    )
    .limit(1)
  const [row] = rows
  return row === undefined ? undefined : toCondition(row)
}

export async function icd10Exists(
  scope: TenantContext,
  code: string,
): Promise<boolean> {
  const rows = await scope.orm
    .select({ code: icd10Codes.code })
    .from(icd10Codes)
    .where(eq(icd10Codes.code, code))
    .limit(1)
  return rows.length > 0
}

export async function insertCondition(
  scope: TenantContext,
  row: {
    readonly id: Id
    readonly patientId: Id
    readonly text: string
    readonly icd10Code: string | null
    readonly onsetDate: string | null
    readonly status: ConditionStatus
    readonly at: Instant
  },
): Promise<void> {
  await scope.orm.insert(conditions).values({
    id: row.id,
    clinicId: scope.clinicId,
    patientId: row.patientId,
    createdAt: row.at,
    updatedAt: row.at,
    text: row.text,
    icd10Code: row.icd10Code,
    onsetDate: row.onsetDate,
    status: row.status,
  })
}

export async function updateConditionStatus(
  scope: TenantContext,
  patientId: Id,
  conditionId: Id,
  status: ConditionStatus,
  at: Instant,
): Promise<void> {
  await scope.orm
    .update(conditions)
    .set({ status, updatedAt: at })
    .where(
      and(
        activeConditionWhere(scope, patientId),
        eq(conditions.id, conditionId),
      ),
    )
}

export async function softDeleteCondition(
  scope: TenantContext,
  patientId: Id,
  conditionId: Id,
  at: Instant,
): Promise<void> {
  await scope.orm
    .update(conditions)
    .set({ deletedAt: at, updatedAt: at })
    .where(
      and(
        activeConditionWhere(scope, patientId),
        eq(conditions.id, conditionId),
      ),
    )
}

// Audit rows carry entity, id, action and field names only: never substance, reaction or condition text.
export async function insertHealthAudit(
  scope: TenantContext,
  row: AuditRow,
): Promise<void> {
  await scope.orm.insert(auditLog).values({
    id: row.id,
    clinicId: scope.clinicId,
    actorId: scope.userId,
    entity: row.entity,
    entityId: row.entityId,
    action: row.action,
    diffJson: { fields: [...row.fields] },
    createdAt: row.createdAt,
    ip: null,
  })
}

function activeAllergyWhere(scope: TenantContext, patientId: Id) {
  return and(
    eq(allergies.clinicId, scope.clinicId),
    eq(allergies.patientId, patientId),
    isNull(allergies.deletedAt),
  )
}

function activeConditionWhere(scope: TenantContext, patientId: Id) {
  return and(
    eq(conditions.clinicId, scope.clinicId),
    eq(conditions.patientId, patientId),
    isNull(conditions.deletedAt),
  )
}

function toCondition(row: typeof conditions.$inferSelect): Condition {
  return conditionSchema.parse({
    id: row.id,
    text: row.text,
    icd10Code: row.icd10Code,
    onsetDate: row.onsetDate,
    status: row.status,
    createdAt: new Date(row.createdAt).toISOString(),
  })
}
