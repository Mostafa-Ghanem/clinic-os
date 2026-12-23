import type { Database } from "@clinic-os/db/db"
import { type Id, idSchema } from "@clinic-os/shared/base"
import {
  allergyCreateSchema,
  allergyStatusSchema,
  conditionCreateSchema,
  conditionPatchSchema,
} from "@clinic-os/shared/patient-records"
import type { Permission } from "@clinic-os/shared/permissions"
import type { Handler, Hono } from "hono"
import { v7 as uuidv7 } from "uuid"
import { type GuardedHandler, requirePermission } from "../../lib/guard.ts"
import { AppError, type HttpEnv, jsonBody, parseInput } from "../../lib/http.ts"
import type { AuthConfig } from "../auth/instance.ts"
import { createPatientHealthService } from "./service.ts"

export interface PatientHealthRouteDeps {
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

// Registers health routes; reads need medical:read, writes need medical:write plus the exact Origin.
export function registerPatientHealthRoutes(
  app: Hono<HttpEnv>,
  deps: PatientHealthRouteDeps,
): void {
  const health = createPatientHealthService({
    clock: deps.clock ?? (() => new Date()),
    newId: deps.newId ?? (() => uuidv7()),
  })
  const base = "/v1/clinics/:clinicId/patients/:patientId"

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
    `${base}/health`,
    guarded("medical:read", false, async (context, scope) => {
      const id = parseInput(
        idSchema,
        context.req.param("patientId"),
        "path.patientId",
      )
      return context.json({ data: await health.getHealth(scope, id) })
    }),
  )

  app.post(
    `${base}/allergies`,
    guarded("medical:write", true, async (context, scope) => {
      const id = parseInput(
        idSchema,
        context.req.param("patientId"),
        "path.patientId",
      )
      const input = await jsonBody(context.req, allergyCreateSchema, "body")
      const created = await health.addAllergy(scope, id, input)
      context.header(
        "Location",
        `/v1/clinics/${scope.clinicId}/patients/${id}/health`,
      )
      return context.json({ data: created }, 201)
    }),
  )

  app.delete(
    `${base}/allergies/:allergyId`,
    guarded("medical:write", true, async (context, scope) => {
      const id = parseInput(
        idSchema,
        context.req.param("patientId"),
        "path.patientId",
      )
      const allergyId = parseInput(
        idSchema,
        context.req.param("allergyId"),
        "path.allergyId",
      )
      await health.deleteAllergy(scope, id, allergyId)
      return context.body(null, 204)
    }),
  )

  app.put(
    `${base}/allergy-status`,
    guarded("medical:write", true, async (context, scope) => {
      const id = parseInput(
        idSchema,
        context.req.param("patientId"),
        "path.patientId",
      )
      const input = await jsonBody(context.req, allergyStatusSchema, "body")
      return context.json({
        data: await health.setAllergyStatus(scope, id, input.status),
      })
    }),
  )

  app.post(
    `${base}/conditions`,
    guarded("medical:write", true, async (context, scope) => {
      const id = parseInput(
        idSchema,
        context.req.param("patientId"),
        "path.patientId",
      )
      const input = await jsonBody(context.req, conditionCreateSchema, "body")
      const created = await health.addCondition(scope, id, input)
      context.header(
        "Location",
        `/v1/clinics/${scope.clinicId}/patients/${id}/health`,
      )
      return context.json({ data: created }, 201)
    }),
  )

  app.patch(
    `${base}/conditions/:conditionId`,
    guarded("medical:write", true, async (context, scope) => {
      const id = parseInput(
        idSchema,
        context.req.param("patientId"),
        "path.patientId",
      )
      const conditionId = parseInput(
        idSchema,
        context.req.param("conditionId"),
        "path.conditionId",
      )
      const input = await jsonBody(context.req, conditionPatchSchema, "body")
      return context.json({
        data: await health.patchCondition(scope, id, conditionId, input.status),
      })
    }),
  )

  app.delete(
    `${base}/conditions/:conditionId`,
    guarded("medical:write", true, async (context, scope) => {
      const id = parseInput(
        idSchema,
        context.req.param("patientId"),
        "path.patientId",
      )
      const conditionId = parseInput(
        idSchema,
        context.req.param("conditionId"),
        "path.conditionId",
      )
      await health.deleteCondition(scope, id, conditionId)
      return context.body(null, 204)
    }),
  )
}
