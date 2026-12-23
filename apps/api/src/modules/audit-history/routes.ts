import type { Database } from "@clinic-os/db/db"
import { dateSchema, idSchema, pageQuerySchema } from "@clinic-os/shared/base"
import { cairoDayBounds } from "@clinic-os/shared/free-slots"
import { auditEntitySchema } from "@clinic-os/shared/patient-records"
import type { Hono } from "hono"
import { requirePermission } from "../../lib/guard.ts"
import { AppError, type HttpEnv, parseInput } from "../../lib/http.ts"
import type { AuthConfig } from "../auth/instance.ts"
import { listAuditHistory } from "./service.ts"

export interface AuditHistorySetup {
  readonly database: Database
  readonly config: AuthConfig
}

const cairoDaySchema = dateSchema.refine((value) => {
  try {
    cairoDayBounds(value)
    return true
  } catch {
    return false
  }
})

const auditQuerySchema = pageQuerySchema.extend({
  entity: auditEntitySchema
    .refine((value) => value !== "medical_file_view")
    .optional(),
  actorId: idSchema.optional(),
  date: cairoDaySchema.optional(),
})

function parseQuery(url: string): Record<string, string> {
  const query: Record<string, string> = {}
  for (const [key, value] of new URL(url).searchParams) {
    if (Object.hasOwn(query, key)) {
      throw new AppError("VALIDATION_ERROR", [
        { path: `query.${key}`, code: "duplicate" },
      ])
    }
    query[key] = value
  }
  return query
}

export function registerAuditHistoryRoutes(
  app: Hono<HttpEnv>,
  setup: AuditHistorySetup,
): void {
  app.get(
    "/v1/clinics/:clinicId/audit",
    requirePermission("audit:read", setup, async (context, scope) => {
      const query = parseInput(
        auditQuerySchema,
        parseQuery(context.req.url),
        "query",
      )
      return context.json(
        await listAuditHistory(scope, {
          page: query.page,
          pageSize: query.pageSize,
          entity: query.entity,
          actorId: query.actorId,
          date: query.date,
        }),
      )
    }),
  )
}
