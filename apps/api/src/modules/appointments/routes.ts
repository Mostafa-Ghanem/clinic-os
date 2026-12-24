import type { Database } from "@clinic-os/db/db"
import {
  appointmentCalendarQuerySchema,
  appointmentCreateSchema,
  appointmentPatchSchema,
  appointmentSlotsQuerySchema,
} from "@clinic-os/shared/appointments"
import { type Id, idSchema } from "@clinic-os/shared/base"
import type { Permission } from "@clinic-os/shared/permissions"
import type { Handler, Hono } from "hono"
import { type GuardedHandler, requirePermission } from "../../lib/guard.ts"
import { AppError, type HttpEnv, jsonBody, parseInput } from "../../lib/http.ts"
import type { AuthConfig } from "../auth/instance.ts"
import { readUserNames } from "../staff-admin/service.ts"
import {
  type AppointmentDepositPort,
  createAppointmentsService,
} from "./service.ts"

export interface AppointmentsSetup {
  readonly database: Database
  readonly config: AuthConfig
  readonly clock?: () => Date
  readonly newId?: () => Id
  readonly bookingCode?: () => string
  readonly deposits?: AppointmentDepositPort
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

export function registerAppointmentRoutes(
  app: Hono<HttpEnv>,
  deps: AppointmentsSetup,
): void {
  const appointments = createAppointmentsService({
    ...(deps.clock === undefined ? {} : { clock: deps.clock }),
    ...(deps.newId === undefined ? {} : { newId: deps.newId }),
    ...(deps.bookingCode === undefined
      ? {}
      : { bookingCode: deps.bookingCode }),
    ...(deps.deposits === undefined ? {} : { deposits: deps.deposits }),
  })
  const base = "/v1/clinics/:clinicId"

  const guarded = (
    permission: Permission,
    mutation: boolean,
    handler: GuardedHandler,
  ): Handler<HttpEnv> => {
    const run = requirePermission(permission, deps, handler)
    return async (context, next) => {
      context.header("Cache-Control", "no-store")
      if (mutation) {
        requireOrigin(context.req.header("origin"), deps.config.trustedOrigin)
      }
      return run(context, next)
    }
  }

  app.get(
    `${base}/appointments`,
    guarded("appointments:read", false, async (context, scope) => {
      const query = parseInput(
        appointmentCalendarQuerySchema,
        parseQuery(context.req.url),
        "query",
      )
      return context.json(await appointments.list(scope, query))
    }),
  )

  app.get(
    `${base}/appointments/:appointmentId`,
    guarded("appointments:read", false, async (context, scope) => {
      const id = parseInput(
        idSchema,
        context.req.param("appointmentId"),
        "path.appointmentId",
      )
      return context.json({ data: await appointments.get(scope, id) })
    }),
  )

  // Who ended a visit, when and in what role: names only, nothing medical.
  app.get(
    `${base}/appointments/:appointmentId/ended`,
    async (context, next) => {
      let found: Awaited<ReturnType<typeof appointments.ending>> = null
      await guarded("appointments:read", false, async (ctx, scope) => {
        const id = parseInput(
          idSchema,
          ctx.req.param("appointmentId"),
          "path.appointmentId",
        )
        found = await appointments.ending(scope, id)
        return ctx.body(null)
      })(context, next)
      // The name is read after the clinic's transaction has finished.
      const ending = found as Awaited<ReturnType<typeof appointments.ending>>
      const actorId = ending?.actorId ?? null
      const names = await readUserNames(
        deps.database,
        actorId === null ? [] : [actorId],
      )
      return context.json({
        data:
          ending === null
            ? null
            : {
                name: actorId === null ? "" : (names.get(actorId) ?? ""),
                role: ending.role,
                at: ending.at,
              },
      })
    },
  )

  app.get(
    `${base}/patients/:patientId/appointments`,
    guarded("appointments:read", false, async (context, scope) => {
      const id = parseInput(
        idSchema,
        context.req.param("patientId"),
        "path.patientId",
      )
      return context.json({ data: await appointments.forPatient(scope, id) })
    }),
  )

  app.get(
    `${base}/appointment-options`,
    guarded("appointments:read", false, async (context, scope) => {
      return context.json({ data: await appointments.options(scope) })
    }),
  )

  app.get(
    `${base}/appointment-slots`,
    guarded("appointments:read", false, async (context, scope) => {
      const query = parseInput(
        appointmentSlotsQuerySchema,
        parseQuery(context.req.url),
        "query",
      )
      return context.json({ data: await appointments.slots(scope, query) })
    }),
  )

  app.post(
    `${base}/appointments`,
    guarded("appointments:write", true, async (context, scope) => {
      const input = await jsonBody(context.req, appointmentCreateSchema, "body")
      const created = await appointments.create(scope, input)
      context.header(
        "Location",
        `/v1/clinics/${scope.clinicId}/appointments/${created.id}`,
      )
      return context.json({ data: created }, 201)
    }),
  )

  app.patch(
    `${base}/appointments/:appointmentId`,
    guarded("appointments:read", true, async (context, scope) => {
      const id = parseInput(
        idSchema,
        context.req.param("appointmentId"),
        "path.appointmentId",
      )
      const input = await jsonBody(context.req, appointmentPatchSchema, "body")
      return context.json({ data: await appointments.patch(scope, id, input) })
    }),
  )
}
