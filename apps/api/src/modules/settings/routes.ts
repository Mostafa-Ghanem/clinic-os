import type { Database } from "@clinic-os/db/db"
import {
  branchCreateSchema,
  branchPatchSchema,
  clinicPatchSchema,
  providerPatchSchema,
  roomCreateSchema,
  roomPatchSchema,
} from "@clinic-os/shared/administration"
import { type Id, idSchema } from "@clinic-os/shared/base"
import type { Permission } from "@clinic-os/shared/permissions"
import type { Handler, Hono } from "hono"
import { v7 as uuidv7 } from "uuid"
import { type GuardedHandler, requirePermission } from "../../lib/guard.ts"
import { AppError, type HttpEnv, jsonBody, parseInput } from "../../lib/http.ts"
import type { AuthConfig } from "../auth/instance.ts"
import { createSettingsService } from "./service.ts"

export interface SettingsSetup {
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

export function registerSettingsRoutes(
  app: Hono<HttpEnv>,
  setup: SettingsSetup,
): void {
  const settings = createSettingsService({
    clock: setup.clock ?? (() => new Date()),
    newId: setup.newId ?? (() => uuidv7()),
  })
  const base = "/v1/clinics/:clinicId"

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
    `${base}/profile`,
    guarded("clinic:read", false, async (context, scope) =>
      context.json({ data: await settings.readProfile(scope) }),
    ),
  )

  app.get(
    `${base}/settings`,
    guarded("settings:write", false, async (context, scope) =>
      context.json({ data: await settings.readSettings(scope) }),
    ),
  )

  app.patch(
    `${base}/settings`,
    guarded("settings:write", true, async (context, scope) => {
      const input = await jsonBody(context.req, clinicPatchSchema, "body")
      return context.json({ data: await settings.renameClinic(scope, input) })
    }),
  )

  app.post(
    `${base}/branches`,
    guarded("settings:write", true, async (context, scope) => {
      const input = await jsonBody(context.req, branchCreateSchema, "body")
      const branch = await settings.createBranch(scope, input)
      context.header("Location", `/v1/clinics/${scope.clinicId}/settings`)
      return context.json({ data: branch }, 201)
    }),
  )

  app.patch(
    `${base}/branches/:branchId`,
    guarded("settings:write", true, async (context, scope) => {
      const id = parseInput(
        idSchema,
        context.req.param("branchId"),
        "path.branchId",
      )
      const input = await jsonBody(context.req, branchPatchSchema, "body")
      return context.json({
        data: await settings.patchBranch(scope, id, input),
      })
    }),
  )

  app.post(
    `${base}/rooms`,
    guarded("settings:write", true, async (context, scope) => {
      const input = await jsonBody(context.req, roomCreateSchema, "body")
      const room = await settings.createRoom(scope, input)
      context.header("Location", `/v1/clinics/${scope.clinicId}/settings`)
      return context.json({ data: room }, 201)
    }),
  )

  app.patch(
    `${base}/rooms/:roomId`,
    guarded("settings:write", true, async (context, scope) => {
      const id = parseInput(
        idSchema,
        context.req.param("roomId"),
        "path.roomId",
      )
      const input = await jsonBody(context.req, roomPatchSchema, "body")
      return context.json({ data: await settings.patchRoom(scope, id, input) })
    }),
  )

  app.patch(
    `${base}/providers/:providerId`,
    guarded("settings:write", true, async (context, scope) => {
      const id = parseInput(
        idSchema,
        context.req.param("providerId"),
        "path.providerId",
      )
      const input = await jsonBody(context.req, providerPatchSchema, "body")
      return context.json({
        data: await settings.patchProvider(scope, id, input),
      })
    }),
  )
}
