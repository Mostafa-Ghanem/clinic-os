import { AUDIT_ENTITIES } from "@clinic-os/shared/patient-records"
import { type SQL, sql } from "drizzle-orm"
import { z } from "zod"
import type { TenantContext } from "../../lib/tenancy.ts"

export interface AuditHistoryQuery {
  readonly page: number
  readonly pageSize: number
  readonly entity?: string | undefined
  readonly actorId?: string | undefined
  readonly startsAt?: string | undefined
  readonly endsAt?: string | undefined
}

export interface AuditRow {
  readonly id: string
  readonly actorId: string | null
  readonly entity: string
  readonly entityId: string
  readonly action: string
  readonly diffJson: unknown
  readonly createdAt: string
}

export interface AuditRowsPage {
  readonly rows: readonly AuditRow[]
  readonly total: number
}

const auditRowSchema = z.object({
  total: z.coerce.number().int().min(0),
  id: z.string().nullable(),
  actor_id: z.string().nullable(),
  entity: z.string().nullable(),
  entity_id: z.string().nullable(),
  action: z.string().nullable(),
  diff_json: z.unknown(),
  created_at: z.string().nullable(),
})

const AUDIT_HISTORY_ENTITIES = AUDIT_ENTITIES.filter(
  (entity) => entity !== "medical_file_view",
)

// Medical file views have their own route, so they never appear here.
export async function listAuditRows(
  scope: TenantContext,
  query: AuditHistoryQuery,
): Promise<AuditRowsPage> {
  const filters: SQL[] = [
    sql`a.clinic_id = ${scope.clinicId}`,
    sql`a.entity <> 'medical_file_view'`,
    sql`a.entity IN (${sql.join(
      AUDIT_HISTORY_ENTITIES.map((entity) => sql`${entity}`),
      sql`, `,
    )})`,
  ]
  if (query.entity !== undefined) {
    filters.push(sql`a.entity = ${query.entity}`)
  }
  if (query.actorId !== undefined) {
    filters.push(sql`a.actor_id = ${query.actorId}`)
  }
  if (query.startsAt !== undefined && query.endsAt !== undefined) {
    filters.push(sql`a.created_at >= ${query.startsAt}`)
    filters.push(sql`a.created_at < ${query.endsAt}`)
  }
  const where = sql.join(filters, sql` AND `)
  const offset = (query.page - 1) * query.pageSize

  // One statement, so the page and the total come from the same snapshot.
  const rawRows = await scope.orm.execute(sql`
    WITH filtered AS (
      SELECT a.id, a.actor_id, a.entity, a.entity_id, a.action, a.diff_json,
             a.created_at
      FROM public.audit_log AS a
      WHERE ${where}
    ),
    total_count AS (
      SELECT COUNT(*)::int AS total
      FROM filtered
    ),
    paged AS (
      SELECT f.*
      FROM filtered AS f
      ORDER BY f.created_at DESC, f.id DESC
      LIMIT ${query.pageSize}
      OFFSET ${offset}
    )
    SELECT
      tc.total,
      p.id,
      p.actor_id,
      p.entity,
      p.entity_id,
      p.action,
      p.diff_json,
      p.created_at
    FROM total_count AS tc
    LEFT JOIN paged AS p ON TRUE
    ORDER BY p.created_at DESC NULLS LAST, p.id DESC NULLS LAST
  `)

  const rows = z.array(auditRowSchema).parse(rawRows)
  const total = rows[0]?.total ?? 0
  const data: AuditRow[] = []
  for (const row of rows) {
    if (row.id === null) {
      continue
    }
    if (
      row.entity === null ||
      row.entity_id === null ||
      row.action === null ||
      row.created_at === null
    ) {
      throw new Error("Audit row missing required columns")
    }
    data.push({
      id: row.id,
      actorId: row.actor_id,
      entity: row.entity,
      entityId: row.entity_id,
      action: row.action,
      diffJson: row.diff_json,
      createdAt: row.created_at,
    })
  }
  return { rows: data, total }
}
