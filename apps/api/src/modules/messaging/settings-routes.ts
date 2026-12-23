import type { Database } from "@clinic-os/db/db"
import type { Id } from "@clinic-os/shared/base"
import { bookingSettingsUpdateSchema } from "@clinic-os/shared/booking-settings"
import type { Hono } from "hono"
import { v7 as uuidv7 } from "uuid"
import { type GuardedHandler, requirePermission } from "../../lib/guard.ts"
import { AppError, type HttpEnv, jsonBody } from "../../lib/http.ts"
import type { AuthConfig } from "../auth/instance.ts"
import { createSettingsService } from "./settings-service.ts"

export type SettingsRoutesSetup = {
  readonly database: Database
  readonly config: AuthConfig
  readonly newId?: () => Id
  readonly clock?: () => Date
}

export function registerBookingSettingsRoutes(
  app: Hono<HttpEnv>,
  setup: SettingsRoutesSetup,
): void {
  const service = createSettingsService({
    clock: setup.clock ?? (() => new Date()),
    newId: setup.newId ?? (() => uuidv7()),
  })
  const base = "/v1/clinics/:clinicId/booking-settings"
  const get: GuardedHandler = async (context, scope) =>
    context.json({ data: await service.get(scope) })
  const put: GuardedHandler = async (context, scope) =>
    context.json({
      data: await service.put(
        scope,
        await jsonBody(context.req, bookingSettingsUpdateSchema, "body"),
      ),
    })
  app.get(base, requirePermission("settings:write", setup, get))
  app.put(base, async (context, next) => {
    if (context.req.header("origin") !== setup.config.trustedOrigin)
      throw new AppError("FORBIDDEN")
    return requirePermission("settings:write", setup, put)(context, next)
  })
}
