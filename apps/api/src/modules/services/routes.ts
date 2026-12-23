import type { Database } from "@clinic-os/db/db"
import { type Id, idSchema, pageQuerySchema } from "@clinic-os/shared/base"
import type { Permission } from "@clinic-os/shared/permissions"
import {
  serviceCreateSchema,
  servicePatchSchema,
} from "@clinic-os/shared/services"
import type { Handler, Hono } from "hono"
import { v7 as uuidv7 } from "uuid"
import { type GuardedHandler, requirePermission } from "../../lib/guard.ts"
import { AppError, type HttpEnv, jsonBody, parseInput } from "../../lib/http.ts"
import type { AuthConfig } from "../auth/instance.ts"
import { createServicesService } from "./service.ts"

export interface ServicesSetup {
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

export function mountServiceRoutes(
  app: Hono<HttpEnv>,
  setup: ServicesSetup,
): void {
  const services = createServicesService({
    clock: setup.clock ?? (() => new Date()),
    newId: setup.newId ?? (() => uuidv7()),
  })
  const base = "/v1/clinics/:clinicId/services"

  // Mutations check the exact Origin before the guard reads the session.
  const guarded = (
    permission: Permission,
    mutation: boolean,
    handler: GuardedHandler,
  ): Handler<HttpEnv> => {
    const run = requirePermission(permission, setup, handler)
    return async (context, next) => {
      if (mutation)
        requireOrigin(context.req.header("origin"), setup.config.trustedOrigin)
      return run(context, next)
    }
  }

  app.get(
    base,
    guarded("services:read", false, async (context, scope) => {
      const pagination = parseInput(
        pageQuerySchema,
        parseQuery(context.req.url),
        "query",
      )
      return context.json(await services.list(scope, pagination))
    }),
  )

  app.get(
    `${base}/:serviceId`,
    guarded("services:read", false, async (context, scope) => {
      const id = parseInput(
        idSchema,
        context.req.param("serviceId"),
        "path.serviceId",
      )
      return context.json({ data: await services.get(scope, id) })
    }),
  )

  app.post(
    base,
    guarded("services:write", true, async (context, scope) => {
      const input = await jsonBody(context.req, serviceCreateSchema, "body")
      const service = await services.create(scope, input)
      context.header(
        "Location",
        `/v1/clinics/${scope.clinicId}/services/${service.id}`,
      )
      return context.json({ data: service }, 201)
    }),
  )

  app.patch(
    `${base}/:serviceId`,
    guarded("services:write", true, async (context, scope) => {
      const id = parseInput(
        idSchema,
        context.req.param("serviceId"),
        "path.serviceId",
      )
      const input = await jsonBody(context.req, servicePatchSchema, "body")
      return context.json({ data: await services.patch(scope, id, input) })
    }),
  )

  app.delete(
    `${base}/:serviceId`,
    guarded("services:write", true, async (context, scope) => {
      const id = parseInput(
        idSchema,
        context.req.param("serviceId"),
        "path.serviceId",
      )
      await services.remove(scope, id)
      return context.body(null, 204)
    }),
  )
}
