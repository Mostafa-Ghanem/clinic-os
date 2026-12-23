import type { Database } from "@clinic-os/db/db"
import { icdSearchQuerySchema } from "@clinic-os/shared/visits"
import type { Hono } from "hono"
import { requirePermission } from "../../lib/guard.ts"
import { AppError, type HttpEnv, parseInput } from "../../lib/http.ts"
import type { AuthConfig } from "../auth/instance.ts"
import { createIcdService } from "./service.ts"

export interface IcdSetup {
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

export function registerIcdRoutes(app: Hono<HttpEnv>, deps: IcdSetup): void {
  const icd = createIcdService()

  app.get(
    "/v1/clinics/:clinicId/icd10",
    requirePermission("medical:read", deps, async (context, scope) => {
      context.header("Cache-Control", "no-store")
      const query = parseInput(
        icdSearchQuerySchema,
        parseQuery(context.req.url),
        "query",
      )
      return context.json(await icd.search(scope, query))
    }),
  )
}
