import type { Database } from "@clinic-os/db/db"
import { type Id, idSchema } from "@clinic-os/shared/base"
import type { Handler, Hono } from "hono"
import { z } from "zod"
import { type GuardedHandler, requirePermission } from "../../lib/guard.ts"
import { AppError, type HttpEnv, jsonBody, parseInput } from "../../lib/http.ts"
import type { AuthConfig } from "../auth/instance.ts"
import {
  type InviteClock,
  issueStaffInvite,
  listPendingStaffInvites,
  revokeStaffInvite,
} from "../auth/invite.ts"

export interface InvitationAdminDeps {
  readonly database: Database
  readonly config: AuthConfig
  readonly clock?: InviteClock
}

// The managed flow takes a plain record so the strict invite schema, not the
// route, decides which keys are allowed. Any injected key such as
// managedClinicId is refused with a 400.
const managedInviteBodySchema = z.record(z.string(), z.unknown())

function requireOrigin(
  headerOrigin: string | undefined,
  trustedOrigin: string,
): void {
  if (headerOrigin !== trustedOrigin) {
    throw new AppError("FORBIDDEN")
  }
}

export function registerInvitationAdminRoutes(
  app: Hono<HttpEnv>,
  deps: InvitationAdminDeps,
): void {
  const clock: InviteClock = deps.clock ?? (() => new Date())
  const base = "/v1/clinics/:clinicId"

  // Mutations check the exact Origin before the guard reads the session.
  const guarded = (
    handler: GuardedHandler,
    mutation: boolean,
  ): Handler<HttpEnv> => {
    const run = requirePermission("staff:invite", deps, handler)
    return async (context, next) => {
      if (mutation) {
        requireOrigin(context.req.header("origin"), deps.config.trustedOrigin)
      }
      return run(context, next)
    }
  }

  app.post(
    `${base}/staff/managed-invites`,
    guarded(async (context, scope) => {
      const input = await jsonBody(context.req, managedInviteBodySchema, "body")
      const result = await issueStaffInvite(scope, input, clock, true)
      return context.json({ data: result }, 201)
    }, true),
  )

  app.get(
    `${base}/staff-invitations`,
    guarded(async (context, scope) => {
      const rows = await listPendingStaffInvites(scope, clock)
      return context.json({ data: rows }, 200)
    }, false),
  )

  app.post(
    `${base}/staff-invitations/:invitationId/revoke`,
    guarded(async (context, scope) => {
      const invitationId: Id = parseInput(
        idSchema,
        context.req.param("invitationId"),
        "params",
      )
      await revokeStaffInvite(scope, invitationId, clock)
      return context.body(null, 204)
    }, true),
  )
}
