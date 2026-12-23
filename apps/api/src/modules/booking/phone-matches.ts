import type { Database } from "@clinic-os/db/db"
import { type Id, idSchema } from "@clinic-os/shared/base"
import { bookingPhoneMatchActionSchema } from "@clinic-os/shared/booking"
import { hasPermission } from "@clinic-os/shared/permissions"
import type { Hono } from "hono"
import { v7 as uuidv7 } from "uuid"
import { z } from "zod"
import { requirePermission } from "../../lib/guard.ts"
import { AppError, type HttpEnv, jsonBody, parseInput } from "../../lib/http.ts"
import type { AuthConfig } from "../auth/instance.ts"
import { listPhoneMatches, resolvePhoneMatch } from "./phone-match-service.ts"

export interface PhoneMatchRoutesDeps {
  readonly database: Database
  readonly config: AuthConfig
  readonly clock?: () => Date
  readonly newId?: () => Id
}

const resolveSchema = z.strictObject({ action: bookingPhoneMatchActionSchema })

export function registerPhoneMatchRoutes(
  app: Hono<HttpEnv>,
  deps: PhoneMatchRoutesDeps,
): void {
  const clock = deps.clock ?? (() => new Date())
  const newId = deps.newId ?? uuidv7
  const base = "/v1/clinics/:clinicId/booking-phone-matches"

  app.get(
    base,
    requirePermission("patients:read", deps, async (context, scope) => {
      if (!hasPermission(scope.role, "appointments:read")) {
        throw new AppError("FORBIDDEN")
      }
      return context.json({
        data: await listPhoneMatches(scope, clock().toISOString()),
      })
    }),
  )

  app.post(
    `${base}/:matchId/resolve`,
    requirePermission("patients:write", deps, async (context, scope) => {
      if (!hasPermission(scope.role, "appointments:write")) {
        throw new AppError("FORBIDDEN")
      }
      const matchId = parseInput(
        idSchema,
        context.req.param("matchId"),
        "path.matchId",
      )
      const { action } = await jsonBody(context.req, resolveSchema, "body")
      const data = await resolvePhoneMatch(scope, matchId, action, {
        now: clock().toISOString(),
        newId,
      })
      return context.json({ data })
    }),
  )
}
