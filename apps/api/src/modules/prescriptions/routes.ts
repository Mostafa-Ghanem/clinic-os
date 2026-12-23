import type { Database } from "@clinic-os/db/db"
import { type Id, idSchema } from "@clinic-os/shared/base"
import type { Permission } from "@clinic-os/shared/permissions"
import {
  prescriptionPrintSchema,
  prescriptionPutSchema,
} from "@clinic-os/shared/prescriptions"
import type { Handler, Hono } from "hono"
import { v7 as uuidv7 } from "uuid"
import { type GuardedHandler, requirePermission } from "../../lib/guard.ts"
import { AppError, type HttpEnv, jsonBody, parseInput } from "../../lib/http.ts"
import type { AuthConfig } from "../auth/instance.ts"
import {
  getPrescription,
  printPrescription,
  putPrescription,
} from "./service.ts"

export interface PrescriptionSetup {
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

// Mutations check the exact Origin before the guard reads the session.
function guarded(
  setup: PrescriptionSetup,
  permission: Permission,
  mutation: boolean,
  handler: GuardedHandler,
): Handler<HttpEnv> {
  const run = requirePermission(permission, setup, handler)
  return async (context, next) => {
    if (mutation) {
      requireOrigin(context.req.header("origin"), setup.config.trustedOrigin)
    }
    return run(context, next)
  }
}

function pathIds(context: Parameters<GuardedHandler>[0]): {
  patientId: Id
  visitId: Id
} {
  return {
    patientId: parseInput(
      idSchema,
      context.req.param("patientId"),
      "path.patientId",
    ),
    visitId: parseInput(idSchema, context.req.param("visitId"), "path.visitId"),
  }
}

// Registered by the medical lane. The lane wiring is outside this packet.
export function registerPrescriptionRoutes(
  app: Hono<HttpEnv>,
  setup: PrescriptionSetup,
): void {
  const deps = {
    clock: setup.clock ?? (() => new Date()),
    newId: setup.newId ?? (() => uuidv7()),
  }
  const base =
    "/v1/clinics/:clinicId/patients/:patientId/visits/:visitId/prescription"

  app.get(
    base,
    guarded(setup, "medical:read", false, async (context, scope) => {
      const { patientId, visitId } = pathIds(context)
      const dto = await getPrescription(scope, deps, patientId, visitId)
      return context.json({ data: dto })
    }),
  )

  app.put(
    base,
    guarded(setup, "medical:write", true, async (context, scope) => {
      const { patientId, visitId } = pathIds(context)
      const input = await jsonBody(context.req, prescriptionPutSchema, "body")
      const result = await putPrescription(
        scope,
        deps,
        patientId,
        visitId,
        input,
      )
      if (!result.created) {
        return context.json({ data: result.dto }, 200)
      }
      context.header(
        "Location",
        `/v1/clinics/${scope.clinicId}/patients/${patientId}/visits/${visitId}/prescription`,
      )
      return context.json({ data: result.dto }, 201)
    }),
  )

  app.post(
    `${base}/print`,
    guarded(setup, "medical:write", true, async (context, scope) => {
      const { patientId, visitId } = pathIds(context)
      const input = await jsonBody(context.req, prescriptionPrintSchema, "body")
      const dto = await printPrescription(
        scope,
        deps,
        patientId,
        visitId,
        input,
      )
      return context.json({ data: dto }, 200)
    }),
  )
}
