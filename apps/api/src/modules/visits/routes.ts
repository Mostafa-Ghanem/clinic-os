import type { Database } from "@clinic-os/db/db"
import { type Id, idSchema, pageQuerySchema } from "@clinic-os/shared/base"
import type { Permission } from "@clinic-os/shared/permissions"
import { visitCreateSchema, visitPatchSchema } from "@clinic-os/shared/visits"
import type { Handler, Hono } from "hono"
import { v7 as uuidv7 } from "uuid"
import { type GuardedHandler, requirePermission } from "../../lib/guard.ts"
import { AppError, type HttpEnv, jsonBody, parseInput } from "../../lib/http.ts"
import type { AuthConfig } from "../auth/instance.ts"
import { createVisitsService } from "./service.ts"

export interface VisitRouteDeps {
  readonly database: Database
  readonly config: AuthConfig
  readonly clock?: () => Date
  readonly newId?: () => Id
}

function requireOrigin(
  headerOrigin: string | undefined,
  trustedOrigin: string,
): void {
  if (headerOrigin !== trustedOrigin) {
    throw new AppError("FORBIDDEN")
  }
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

// Registers visit routes; reads need medical:read, writes need medical:write plus the exact Origin.
export function registerVisitRoutes(
  app: Hono<HttpEnv>,
  deps: VisitRouteDeps,
): void {
  const visits = createVisitsService({
    clock: deps.clock ?? (() => new Date()),
    newId: deps.newId ?? (() => uuidv7()),
  })
  const base = "/v1/clinics/:clinicId/patients/:patientId/visits"

  const guarded = (
    permission: Permission,
    mutation: boolean,
    handler: GuardedHandler,
  ): Handler<HttpEnv> => {
    const run = requirePermission(permission, deps, handler)
    return async (context, next) => {
      if (mutation) {
        requireOrigin(context.req.header("origin"), deps.config.trustedOrigin)
      }
      return run(context, next)
    }
  }

  app.get(
    base,
    guarded("medical:read", false, async (context, scope) => {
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
        await visits.list(scope, patientId, query.page, query.pageSize),
      )
    }),
  )

  app.get(
    `${base}/:visitId`,
    guarded("medical:read", false, async (context, scope) => {
      const patientId = parseInput(
        idSchema,
        context.req.param("patientId"),
        "path.patientId",
      )
      const visitId = parseInput(
        idSchema,
        context.req.param("visitId"),
        "path.visitId",
      )
      return context.json({
        data: await visits.get(scope, patientId, visitId),
      })
    }),
  )

  app.post(
    base,
    guarded("medical:write", true, async (context, scope) => {
      const patientId = parseInput(
        idSchema,
        context.req.param("patientId"),
        "path.patientId",
      )
      const input = await jsonBody(context.req, visitCreateSchema, "body")
      const created = await visits.create(scope, patientId, input)
      context.header(
        "Location",
        `/v1/clinics/${scope.clinicId}/patients/${patientId}/visits/${created.id}`,
      )
      return context.json({ data: created }, 201)
    }),
  )

  app.patch(
    `${base}/:visitId`,
    guarded("medical:write", true, async (context, scope) => {
      const patientId = parseInput(
        idSchema,
        context.req.param("patientId"),
        "path.patientId",
      )
      const visitId = parseInput(
        idSchema,
        context.req.param("visitId"),
        "path.visitId",
      )
      const input = await jsonBody(context.req, visitPatchSchema, "body")
      return context.json({
        data: await visits.patch(scope, patientId, visitId, input),
      })
    }),
  )
}
