import { type AuditAction, auditLog } from "@clinic-os/db/schema/audit"
import { patients } from "@clinic-os/db/schema/patients"
import type { Id, Instant } from "@clinic-os/shared/base"
import {
  type EmergencyContact,
  type Patient,
  patientSchema,
} from "@clinic-os/shared/patients"
import { and, eq, isNull, sql } from "drizzle-orm"
import { z } from "zod"
import type { TenantContext } from "../../lib/tenancy.ts"

export type PatientSearch =
  | { readonly kind: "all" }
  | { readonly kind: "none" }
  | { readonly kind: "phone"; readonly value: string }
  | { readonly kind: "nationalId"; readonly value: string }
  | { readonly kind: "name"; readonly pattern: string }

export interface PatientColumns {
  readonly fullName: string
  readonly fullNameNormalized: string
  readonly sex: Patient["sex"]
  readonly birthDate: string | null
  readonly phoneE164: string | null
  readonly nationalId: string | null
  readonly address: string | null
  readonly bloodGroup: Patient["bloodGroup"]
  readonly emergencyContact: EmergencyContact | null
}

export interface NewPatientRow extends PatientColumns {
  readonly id: Id
  readonly createdAt: Instant
  readonly updatedAt: Instant
}

export interface DuplicateCriteria {
  readonly fullNameNormalized: string
  readonly birthDate: string | null
  readonly phoneE164: string | null
  readonly nationalId: string | null
  readonly excludeId: Id | null
  readonly limit: number
}

export interface DuplicateFlags {
  readonly id: Id
  readonly fullName: string
  readonly nationalMatch: boolean
  readonly phoneMatch: boolean
  readonly nameMatch: boolean
}

export interface AuditRow {
  readonly id: Id
  readonly entityId: Id
  readonly action: AuditAction
  readonly diffJson: Record<string, unknown>
  readonly createdAt: Instant
}

// Timestamps are rendered as UTC ISO text so the DTO parse needs no driver mapping.
const PATIENT_JSON = sql`json_build_object(
  'id', pt.id,
  'fullName', pt.full_name,
  'sex', pt.sex,
  'birthDate', to_char(pt.birth_date, 'YYYY-MM-DD'),
  'phoneE164', pt.phone_e164,
  'nationalId', pt.national_id,
  'address', pt.address,
  'bloodGroup', pt.blood_group,
  'emergencyContact', pt.emergency_contact,
  'createdAt', to_char(pt.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  'updatedAt', to_char(pt.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
)`

const listRowSchema = z.object({
  total: z.coerce.number().int().min(0),
  rows: z.unknown(),
})

const singleRowSchema = z.object({ patient: z.unknown() })

const duplicateRowSchema = z.object({
  id: z.string(),
  fullName: z.string(),
  nationalMatch: z.boolean(),
  phoneMatch: z.boolean(),
  nameMatch: z.boolean(),
})

// Drivers may return json as text or as parsed values.
function parseJsonValue(value: unknown): unknown {
  return typeof value === "string" ? JSON.parse(value) : value
}

function searchClause(search: PatientSearch) {
  switch (search.kind) {
    case "all":
      return sql`TRUE`
    case "none":
      return sql`FALSE`
    case "phone":
      return sql`pt.phone_e164 = ${search.value}`
    case "nationalId":
      return sql`pt.national_id = ${search.value}`
    case "name":
      return sql`pt.full_name_normalized LIKE ${search.pattern}`
  }
}

export async function lockPatient(
  scope: TenantContext,
  id: Id,
): Promise<boolean> {
  const rows = await scope.orm
    .select({ id: patients.id })
    .from(patients)
    .where(
      and(
        eq(patients.clinicId, scope.clinicId),
        eq(patients.id, id),
        isNull(patients.deletedAt),
      ),
    )
    .for("update")
  return rows.length === 1
}

export async function findPatient(
  scope: TenantContext,
  id: Id,
): Promise<Patient | undefined> {
  const rows = await scope.orm.execute(sql`
    SELECT ${PATIENT_JSON} AS patient
    FROM patients AS pt
    WHERE pt.clinic_id = ${scope.clinicId}
      AND pt.id = ${id}
      AND pt.deleted_at IS NULL
  `)
  const [row] = rows
  if (row === undefined) return undefined
  return patientSchema.parse(parseJsonValue(singleRowSchema.parse(row).patient))
}

// One statement gives the page and the total from the same snapshot.
export async function listPatients(
  scope: TenantContext,
  search: PatientSearch,
  page: number,
  pageSize: number,
): Promise<{ readonly total: number; readonly rows: unknown[] }> {
  const offset = (page - 1) * pageSize
  const result = await scope.orm.execute(sql`
    SELECT
      COUNT(*)::text AS total,
      COALESCE(
        json_agg(matched.patient ORDER BY matched.rn)
          FILTER (WHERE matched.rn > ${offset} AND matched.rn <= ${offset + pageSize}),
        '[]'::json
      ) AS rows
    FROM (
      SELECT
        ${PATIENT_JSON} AS patient,
        ROW_NUMBER() OVER (ORDER BY pt.created_at DESC, pt.id DESC) AS rn
      FROM patients AS pt
      WHERE pt.clinic_id = ${scope.clinicId}
        AND pt.deleted_at IS NULL
        AND ${searchClause(search)}
    ) AS matched
  `)
  const [row] = result
  const parsed = listRowSchema.parse(row ?? { total: 0, rows: [] })
  const rows = parseJsonValue(parsed.rows)
  return {
    total: parsed.total,
    rows: Array.isArray(rows) ? rows : [],
  }
}

export async function findDuplicates(
  scope: TenantContext,
  criteria: DuplicateCriteria,
): Promise<DuplicateFlags[]> {
  const nationalMatch =
    criteria.nationalId === null
      ? sql`FALSE`
      : sql`pt.national_id = ${criteria.nationalId}`
  const phoneMatch =
    criteria.phoneE164 === null
      ? sql`FALSE`
      : sql`pt.phone_e164 = ${criteria.phoneE164}`
  const nameMatch =
    criteria.birthDate === null
      ? sql`FALSE`
      : sql`(pt.full_name_normalized = ${criteria.fullNameNormalized} AND pt.birth_date = ${criteria.birthDate})`
  const excluded =
    criteria.excludeId === null
      ? sql`TRUE`
      : sql`pt.id <> ${criteria.excludeId}`

  const rows = await scope.orm.execute(sql`
    SELECT
      pt.id AS "id",
      pt.full_name AS "fullName",
      COALESCE((${nationalMatch}), FALSE) AS "nationalMatch",
      COALESCE((${phoneMatch}), FALSE) AS "phoneMatch",
      COALESCE((${nameMatch}), FALSE) AS "nameMatch"
    FROM patients AS pt
    WHERE pt.clinic_id = ${scope.clinicId}
      AND pt.deleted_at IS NULL
      AND ${excluded}
      AND ((${nationalMatch}) OR (${phoneMatch}) OR (${nameMatch}))
    ORDER BY pt.created_at DESC, pt.id DESC
    LIMIT ${criteria.limit}
  `)
  return rows.map((row) => duplicateRowSchema.parse(row))
}

export async function insertPatient(
  scope: TenantContext,
  row: NewPatientRow,
): Promise<void> {
  await scope.orm.insert(patients).values({
    id: row.id,
    clinicId: scope.clinicId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    fullName: row.fullName,
    fullNameNormalized: row.fullNameNormalized,
    sex: row.sex,
    birthDate: row.birthDate,
    phoneE164: row.phoneE164,
    nationalId: row.nationalId,
    address: row.address,
    bloodGroup: row.bloodGroup,
    emergencyContact: row.emergencyContact,
  })
}

export async function updatePatient(
  scope: TenantContext,
  id: Id,
  values: PatientColumns & { readonly updatedAt: Instant },
): Promise<void> {
  await scope.orm
    .update(patients)
    .set({
      fullName: values.fullName,
      fullNameNormalized: values.fullNameNormalized,
      sex: values.sex,
      birthDate: values.birthDate,
      phoneE164: values.phoneE164,
      nationalId: values.nationalId,
      address: values.address,
      bloodGroup: values.bloodGroup,
      emergencyContact: values.emergencyContact,
      updatedAt: values.updatedAt,
    })
    .where(
      and(
        eq(patients.clinicId, scope.clinicId),
        eq(patients.id, id),
        isNull(patients.deletedAt),
      ),
    )
}

export async function insertAudit(
  scope: TenantContext,
  row: AuditRow,
): Promise<void> {
  await scope.orm.insert(auditLog).values({
    id: row.id,
    clinicId: scope.clinicId,
    actorId: scope.userId,
    entity: "patient",
    entityId: row.entityId,
    action: row.action,
    diffJson: row.diffJson,
    createdAt: row.createdAt,
    ip: null,
  })
}
