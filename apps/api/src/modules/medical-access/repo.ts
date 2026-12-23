import { auditLog } from "@clinic-os/db/schema/audit"
import { patients } from "@clinic-os/db/schema/patients"
import type { Id, Instant } from "@clinic-os/shared/base"
import {
  MEDICAL_ACCESS_SOURCES,
  type MedicalAccess,
  type MedicalAccessSource,
  medicalAccessSchema,
} from "@clinic-os/shared/patient-records"
import { and, eq, isNull, sql } from "drizzle-orm"
import { z } from "zod"
import type { TenantContext } from "../../lib/tenancy.ts"

export const MEDICAL_FILE_VIEW_ENTITY = "medical_file_view"

export interface MedicalAccessAuditRow {
  readonly id: Id
  readonly patientId: Id
  readonly source: MedicalAccessSource
  readonly createdAt: Instant
}

const listRowSchema = z.object({
  total: z.coerce.number().int().min(0),
  rows: z.unknown(),
})

// Drivers may return json as text or as parsed values.
function parseJsonValue(value: unknown): unknown {
  return typeof value === "string" ? JSON.parse(value) : value
}

export async function patientIsLive(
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

// Append-only: this module only inserts. The diff holds the source code and nothing else.
export async function insertMedicalAccess(
  scope: TenantContext,
  row: MedicalAccessAuditRow,
): Promise<void> {
  await scope.orm.insert(auditLog).values({
    id: row.id,
    clinicId: scope.clinicId,
    actorId: scope.userId,
    entity: MEDICAL_FILE_VIEW_ENTITY,
    entityId: row.patientId,
    action: "create",
    diffJson: { source: row.source },
    createdAt: row.createdAt,
    ip: null,
  })
}

// One statement gives the page and total from the same snapshot.
// Rows with a missing actor or an unknown source are excluded.
export async function listMedicalAccess(
  scope: TenantContext,
  patientId: Id,
  page: number,
  pageSize: number,
): Promise<{ readonly total: number; readonly rows: unknown[] }> {
  const offset = (page - 1) * pageSize
  const sources = sql.join(
    MEDICAL_ACCESS_SOURCES.map((source) => sql`${source}`),
    sql`, `,
  )
  const result = await scope.orm.execute(sql`
    SELECT
      COUNT(*)::text AS total,
      COALESCE(
        json_agg(matched.item ORDER BY matched.rn)
          FILTER (WHERE matched.rn > ${offset} AND matched.rn <= ${offset + pageSize}),
        '[]'::json
      ) AS rows
    FROM (
      SELECT
        json_build_object(
          'id', al.id,
          'actorId', al.actor_id,
          'source', al.diff_json->>'source',
          'createdAt', to_char(al.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
        ) AS item,
        ROW_NUMBER() OVER (ORDER BY al.created_at DESC, al.id DESC) AS rn
      FROM audit_log AS al
      WHERE al.clinic_id = ${scope.clinicId}
        AND al.entity = ${MEDICAL_FILE_VIEW_ENTITY}
        AND al.action = 'create'
        AND al.entity_id = ${patientId}
        AND al.actor_id IS NOT NULL
        AND al.diff_json->>'source' IN (${sources})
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

export function toMedicalAccess(row: unknown): MedicalAccess {
  return medicalAccessSchema.parse(parseJsonValue(row))
}
