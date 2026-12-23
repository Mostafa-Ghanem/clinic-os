import type { Database } from "@clinic-os/db/db"
import { passwordSchema } from "@clinic-os/shared/administration"
import { type Id, idSchema } from "@clinic-os/shared/base"
import type { Hono } from "hono"
import { v7 as uuidv7 } from "uuid"
import { z } from "zod"
import { AppError, type HttpEnv, jsonBody, parseInput } from "../../lib/http.ts"
import type { AuthConfig } from "../auth/instance.ts"
import {
  changeOwnPassword,
  consumeStaffReset,
  issueStaffReset,
} from "./service.ts"

export interface StaffPasswordSetup {
  readonly database: Database
  readonly config: AuthConfig
  readonly clock?: () => Date
  readonly newId?: () => Id
}

const changePasswordSchema = z.strictObject({
  currentPassword: z.string().min(1).max(128),
  newPassword: passwordSchema,
})

const consumeResetSchema = z.strictObject({
  token: z.string(),
  newPassword: passwordSchema,
})

function requireOrigin(
  headerOrigin: string | undefined,
  trustedOrigin: string,
): void {
  if (headerOrigin !== trustedOrigin) throw new AppError("FORBIDDEN")
}

// The reset issuance resolves its own session and membership in one transaction,
// because the guard would hold a second transaction open around it.
export function registerStaffPasswordRoutes(
  app: Hono<HttpEnv>,
  setup: StaffPasswordSetup,
): void {
  const deps = {
    clock: setup.clock ?? (() => new Date()),
    newId: setup.newId ?? (() => uuidv7()),
  }

  app.post("/v1/auth/change-password", async (context) => {
    requireOrigin(context.req.header("origin"), setup.config.trustedOrigin)
    const input = await jsonBody(context.req, changePasswordSchema, "body")
    await changeOwnPassword(
      setup.database,
      setup.config,
      context.req.raw.headers,
      input,
    )
    return context.body(null, 204)
  })

  app.post(
    "/v1/clinics/:clinicId/staff/:membershipId/password-reset",
    async (context) => {
      requireOrigin(context.req.header("origin"), setup.config.trustedOrigin)
      const clinicId = parseInput(
        idSchema,
        context.req.param("clinicId"),
        "path.clinicId",
      )
      const membershipId = parseInput(
        idSchema,
        context.req.param("membershipId"),
        "path.membershipId",
      )
      const issued = await issueStaffReset(
        setup.database,
        setup.config,
        context.req.raw.headers,
        clinicId,
        membershipId,
        deps,
      )
      return context.json({ data: issued }, 201)
    },
  )

  app.post("/v1/auth/staff-password-reset", async (context) => {
    requireOrigin(context.req.header("origin"), setup.config.trustedOrigin)
    const input = await jsonBody(context.req, consumeResetSchema, "body")
    await consumeStaffReset(setup.database, input, deps)
    return context.body(null, 204)
  })
}
