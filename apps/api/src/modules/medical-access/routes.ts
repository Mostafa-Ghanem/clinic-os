import type { Database } from "@clinic-os/db/db"
import { idSchema, pageQuerySchema } from "@clinic-os/shared/base"
import type { Hono } from "hono"
import { requirePermission } from "../../lib/guard.ts"
import { AppError, type HttpEnv, parseInput } from "../../lib/http.ts"
import type { AuthConfig } from "../auth/instance.ts"
import { getMedicalAccessHistory } from "./service.ts"

export interface MedicalAccessRouteDeps {
  readonly database: Database
  readonly config: AuthConfig
}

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

// Owners only: audit:read gates the history of who opened a patient's medical file.
export function registerMedicalAccessRoutes(
  app: Hono<HttpEnv>,
  deps: MedicalAccessRouteDeps,
): void {
  app.get(
    "/v1/clinics/:clinicId/patients/:patientId/medical-access",
    requirePermission("audit:read", deps, async (context, scope) => {
      const patientId = parseInput(
        idSchema,
        context.req.param("patientId"),
        "path.patientId",
      )
      const query = parseInput(
        pageQuerySchema,
        parseQuery(context.req.url),
        "query",
      )
      return context.json(
        await getMedicalAccessHistory(
          scope,
          patientId,
          query.page,
          query.pageSize,
        ),
      )
    }),
  )
}
