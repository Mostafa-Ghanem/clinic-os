import { moneySchema } from "@clinic-os/shared/base"
import { cairoDayBounds } from "@clinic-os/shared/free-slots"
import {
  AUDIT_ROLES,
  type AuditEvent,
  type AuditEventList,
  type AuditSummary,
  auditActionSchema,
  auditEntitySchema,
  auditEventListSchema,
  auditSummarySchema,
  PAYMENT_METHODS,
} from "@clinic-os/shared/patient-records"
import { z } from "zod"
import type { TenantContext } from "../../lib/tenancy.ts"
import { type AuditHistoryQuery, type AuditRow, listAuditRows } from "./repo.ts"

const codeSchema = z.string().regex(/^[a-z][a-z_]{0,39}$/)
const fieldNameSchema = z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/)
// Only the service DTO's own field names can appear, so an unexpected stored
// key never shows up, not even by name.
const SERVICE_DTO_FIELDS: ReadonlySet<string> = new Set([
  "nameAr",
  "nameEn",
  "kind",
  "durationMin",
  "pricePiastres",
  "onlineVisible",
  "providerIds",
  "createdAt",
  "updatedAt",
])

// Only these keys are ever returned, and only with the expected type.
// Every other stored key, including reasons, notes and markers, is dropped.
const SUMMARY_VALUE_SCHEMAS = {
  fields: z.array(fieldNameSchema),
  version: z.int().min(1),
  itemCount: z.int().min(0),
  role: z.enum(AUDIT_ROLES),
  active: z.boolean(),
  fromStatus: codeSchema,
  toStatus: codeSchema,
  method: z.enum(PAYMENT_METHODS),
  amountPiastres: moneySchema,
  discountPiastres: moneySchema,
  differencePiastres: z.int(),
  kind: codeSchema,
  needsReview: z.literal(true),
} as const satisfies Record<keyof AuditSummary, z.ZodType>

type SummaryKey = keyof typeof SUMMARY_VALUE_SCHEMAS

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function pickKnownKeys(diffJson: Record<string, unknown>): AuditSummary {
  const picked: Record<string, unknown> = {}
  for (const key of Object.keys(SUMMARY_VALUE_SCHEMAS) as SummaryKey[]) {
    if (!Object.hasOwn(diffJson, key)) {
      continue
    }
    const parsed = SUMMARY_VALUE_SCHEMAS[key].safeParse(diffJson[key])
    if (parsed.success) {
      picked[key] = parsed.data
    }
  }
  return auditSummarySchema.parse(picked)
}

// Service rows store the full DTO before and after. Report only the names
// of the fields that differ, never their values, so a price stays a name.
function serviceSummary(diffJson: Record<string, unknown>): AuditSummary {
  const before = diffJson.before ?? null
  const after = diffJson.after ?? null
  if (
    !(before === null || isRecord(before)) ||
    !(after === null || isRecord(after))
  ) {
    return {}
  }
  if (before === null && after === null) {
    return {}
  }
  const names = new Set([
    ...Object.keys(before ?? {}),
    ...Object.keys(after ?? {}),
  ])
  const fields = [...names]
    .filter(
      (name) =>
        JSON.stringify(before?.[name] ?? null) !==
        JSON.stringify(after?.[name] ?? null),
    )
    .filter((name) => SERVICE_DTO_FIELDS.has(name))
    .sort()
  return auditSummarySchema.parse({ fields })
}

export function summarizeAuditDiff(
  entity: string,
  diffJson: unknown,
): AuditSummary {
  if (!isRecord(diffJson)) {
    return {}
  }
  return entity === "service"
    ? serviceSummary(diffJson)
    : pickKnownKeys(diffJson)
}

function toUtcIso(value: string): string {
  const normalized = value.replace(" ", "T").replace(/([+-][0-9]{2})$/, "$1:00")
  const parsed = new Date(normalized)
  if (Number.isNaN(parsed.getTime())) {
    throw new Error("Invalid database timestamp")
  }
  return parsed.toISOString()
}

function toAuditEvent(row: AuditRow): AuditEvent {
  return {
    id: row.id,
    actorId: row.actorId,
    entity: auditEntitySchema.parse(row.entity),
    entityId: row.entityId,
    action: auditActionSchema.parse(row.action),
    createdAt: toUtcIso(row.createdAt),
    summary: summarizeAuditDiff(row.entity, row.diffJson),
  }
}

export function cairoDayRange(
  date: string,
): Pick<AuditHistoryQuery, "startsAt" | "endsAt"> {
  const bounds = cairoDayBounds(date)
  return { startsAt: bounds.startsAt, endsAt: bounds.endsAt }
}

export async function listAuditHistory(
  scope: TenantContext,
  query: Omit<AuditHistoryQuery, "startsAt" | "endsAt"> & {
    readonly date?: string | undefined
  },
): Promise<AuditEventList> {
  const range = query.date === undefined ? {} : cairoDayRange(query.date)
  const page = await listAuditRows(scope, {
    page: query.page,
    pageSize: query.pageSize,
    entity: query.entity,
    actorId: query.actorId,
    ...range,
  })
  return auditEventListSchema.parse({
    data: page.rows.map(toAuditEvent),
    page: query.page,
    pageSize: query.pageSize,
    total: page.total,
  })
}
