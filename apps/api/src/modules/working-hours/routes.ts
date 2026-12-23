import type { Database } from "@clinic-os/db/db"
import {
  scheduleExceptionListQuerySchema,
  scheduleExceptionSchema,
  scheduleListQuerySchema,
  scheduleSchema,
} from "@clinic-os/shared/administration"
import { type Id, idSchema } from "@clinic-os/shared/base"
import type { Permission } from "@clinic-os/shared/permissions"
import type { Handler, Hono } from "hono"
import { v7 as uuidv7 } from "uuid"
import { type GuardedHandler, requirePermission } from "../../lib/guard.ts"
import { AppError, type HttpEnv, jsonBody, parseInput } from "../../lib/http.ts"
import type { AuthConfig } from "../auth/instance.ts"
import { createWorkingHoursService } from "./service.ts"

export interface WorkingHoursSetup {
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

export function registerWorkingHoursRoutes(
  app: Hono<HttpEnv>,
  setup: WorkingHoursSetup,
): void {
  const service = createWorkingHoursService({
    clock: setup.clock ?? (() => new Date()),
    newId: setup.newId ?? (() => uuidv7()),
  })
  const base = "/v1/clinics/:clinicId"

  // Owner schedule:write gates every read and write. Mutations check the
  // exact Origin before the guard reads the session.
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
    `${base}/schedules`,
    guarded("schedule:write", false, async (context, scope) => {
      const query = parseInput(
        scheduleListQuerySchema,
        parseQuery(context.req.url),
        "query",
      )
      return context.json(await service.listSchedules(scope, query))
    }),
  )

  app.post(
    `${base}/schedules`,
    guarded("schedule:write", true, async (context, scope) => {
      const input = await jsonBody(context.req, scheduleSchema, "body")
      const created = await service.createSchedule(scope, input)
      context.header(
        "Location",
        `/v1/clinics/${scope.clinicId}/schedules/${created.id}`,
      )
      return context.json({ data: created }, 201)
    }),
  )

  app.patch(
    `${base}/schedules/:scheduleId`,
    guarded("schedule:write", true, async (context, scope) => {
      const id = parseInput(
        idSchema,
        context.req.param("scheduleId"),
        "path.scheduleId",
      )
      const input = await jsonBody(context.req, scheduleSchema, "body")
      return context.json({
        data: await service.patchSchedule(scope, id, input),
      })
    }),
  )

  app.delete(
    `${base}/schedules/:scheduleId`,
    guarded("schedule:write", true, async (context, scope) => {
      const id = parseInput(
        idSchema,
        context.req.param("scheduleId"),
        "path.scheduleId",
      )
      await service.removeSchedule(scope, id)
      return context.body(null, 204)
    }),
  )

  app.get(
    `${base}/schedule-exceptions`,
    guarded("schedule:write", false, async (context, scope) => {
      const query = parseInput(
        scheduleExceptionListQuerySchema,
        parseQuery(context.req.url),
        "query",
      )
      return context.json(await service.listExceptions(scope, query))
    }),
  )

  app.post(
    `${base}/schedule-exceptions`,
    guarded("schedule:write", true, async (context, scope) => {
      const input = await jsonBody(context.req, scheduleExceptionSchema, "body")
      const created = await service.createException(scope, input)
      context.header(
        "Location",
        `/v1/clinics/${scope.clinicId}/schedule-exceptions/${created.view.id}`,
      )
      // bookedCount tells the screen how many patients need a new time.
      return context.json(
        created.bookedCount === null
          ? { data: created.view }
          : { data: created.view, bookedCount: created.bookedCount },
        201,
      )
    }),
  )

  app.patch(
    `${base}/schedule-exceptions/:exceptionId`,
    guarded("schedule:write", true, async (context, scope) => {
      const id = parseInput(
        idSchema,
        context.req.param("exceptionId"),
        "path.exceptionId",
      )
      const input = await jsonBody(context.req, scheduleExceptionSchema, "body")
      return context.json({
        data: await service.patchException(scope, id, input),
      })
    }),
  )

  app.delete(
    `${base}/schedule-exceptions/:exceptionId`,
    guarded("schedule:write", true, async (context, scope) => {
      const id = parseInput(
        idSchema,
        context.req.param("exceptionId"),
        "path.exceptionId",
      )
      await service.removeException(scope, id)
      return context.body(null, 204)
    }),
  )
}
