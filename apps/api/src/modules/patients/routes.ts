import type { Database } from "@clinic-os/db/db"
import { type Id, idSchema } from "@clinic-os/shared/base"
import {
  patientCreateSchema,
  patientDuplicatesRequestSchema,
  patientPatchSchema,
  patientQuerySchema,
} from "@clinic-os/shared/patients"
import type { Permission } from "@clinic-os/shared/permissions"
import type { Handler, Hono } from "hono"
import { v7 as uuidv7 } from "uuid"
import { type GuardedHandler, requirePermission } from "../../lib/guard.ts"
import { AppError, type HttpEnv, jsonBody, parseInput } from "../../lib/http.ts"
import type { AuthConfig } from "../auth/instance.ts"
import { createPatientsService } from "./service.ts"

export interface PatientRoutesDeps {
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

// Registers the patient routes; the production lane mounts this in T1-07c.
export function registerPatientRoutes(
  app: Hono<HttpEnv>,
  deps: PatientRoutesDeps,
): void {
  const patients = createPatientsService({
    clock: deps.clock ?? (() => new Date()),
    newId: deps.newId ?? (() => uuidv7()),
  })
  const base = "/v1/clinics/:clinicId/patients"

  // Mutations check the exact Origin before the guard reads the session.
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
    guarded("patients:read", false, async (context, scope) => {
      const query = parseInput(
        patientQuerySchema,
        parseQuery(context.req.url),
        "query",
      )
      return context.json(await patients.list(scope, query))
    }),
  )

  app.get(
    `${base}/:patientId`,
    guarded("patients:read", false, async (context, scope) => {
      const id = parseInput(
        idSchema,
        context.req.param("patientId"),
        "path.patientId",
      )
      return context.json({ data: await patients.get(scope, id) })
    }),
  )

  app.post(
    base,
    guarded("patients:write", true, async (context, scope) => {
      const input = await jsonBody(context.req, patientCreateSchema, "body")
      const patient = await patients.create(scope, input)
      context.header(
        "Location",
        `/v1/clinics/${scope.clinicId}/patients/${patient.id}`,
      )
      return context.json({ data: patient }, 201)
    }),
  )

  app.patch(
    `${base}/:patientId`,
    guarded("patients:write", true, async (context, scope) => {
      const id = parseInput(
        idSchema,
        context.req.param("patientId"),
        "path.patientId",
      )
      const input = await jsonBody(context.req, patientPatchSchema, "body")
      return context.json({ data: await patients.patch(scope, id, input) })
    }),
  )

  // POST keeps phone and national ID out of the URL.
  app.post(
    `${base}/duplicates`,
    guarded("patients:write", true, async (context, scope) => {
      const input = await jsonBody(
        context.req,
        patientDuplicatesRequestSchema,
        "body",
      )
      return context.json({
        data: await patients.duplicates(scope, input),
      })
    }),
  )
}
