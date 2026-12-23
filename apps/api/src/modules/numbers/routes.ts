import type { Database } from "@clinic-os/db/db"
import { clinicNumbersQuerySchema } from "@clinic-os/shared/numbers"
import type { Hono } from "hono"
import { requirePermission } from "../../lib/guard.ts"
import { AppError, type HttpEnv, parseInput } from "../../lib/http.ts"
import type { AuthConfig } from "../auth/instance.ts"
import { getClinicNumbers } from "./service.ts"

export interface NumbersSetup {
  readonly database: Database
  readonly config: AuthConfig
  readonly clock?: () => Date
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

// Aggregates only: no patient or medical data leaves this route.
export function registerNumbersRoutes(
  app: Hono<HttpEnv>,
  setup: NumbersSetup,
): void {
  const clock = setup.clock ?? (() => new Date())
  app.get(
    "/v1/clinics/:clinicId/numbers",
    requirePermission("reports:read", setup, async (context, scope) => {
      const query = parseInput(
        clinicNumbersQuerySchema,
        parseQuery(context.req.url),
        "query",
      )
      return context.json({
        data: await getClinicNumbers(scope, query, clock),
      })
    }),
  )
}
