import type { Database } from "@clinic-os/db/db"
import { drugSearchQuerySchema } from "@clinic-os/shared/prescriptions"
import type { Hono } from "hono"
import { requirePermission } from "../../lib/guard.ts"
import { AppError, type HttpEnv, parseInput } from "../../lib/http.ts"
import type { AuthConfig } from "../auth/instance.ts"
import { createDrugsService } from "./service.ts"

export interface DrugsSetup {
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

export function registerDrugRoutes(app: Hono<HttpEnv>, deps: DrugsSetup): void {
  const drugs = createDrugsService()

  app.get(
    "/v1/clinics/:clinicId/drugs",
    requirePermission("medical:read", deps, async (context, scope) => {
      context.header("Cache-Control", "no-store")
      const query = parseInput(
        drugSearchQuerySchema,
        parseQuery(context.req.url),
        "query",
      )
      return context.json(await drugs.search(scope, query))
    }),
  )
}
