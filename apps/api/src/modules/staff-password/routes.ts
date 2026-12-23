import type { Database } from "@clinic-os/db/db"
import { passwordSchema } from "@clinic-os/shared/administration"
import { type Id, idSchema } from "@clinic-os/shared/base"
import type { Context, Hono } from "hono"
import { v7 as uuidv7 } from "uuid"
import { z } from "zod"
import {
  AppError,
  type HttpEnv,
  jsonBody,
  onError,
  parseInput,
} from "../../lib/http.ts"
import type { AuthConfig } from "../auth/instance.ts"
import {
  CREDENTIAL_WINDOW_SECONDS,
  resolveClientAddress,
} from "../auth/sign-in-limit.ts"
import {
  changeOwnPassword,
  consumeStaffReset,
  countResetAttempt,
  issueStaffReset,
} from "./service.ts"

export interface StaffPasswordSetup {
  readonly database: Database
  readonly config: AuthConfig
  readonly clock?: () => Date
  readonly newId?: () => Id
  readonly trustedRelays?: ReadonlySet<string>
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

// The immediate socket peer, or undefined when the server exposes none.
function socketPeer(env: unknown): string | undefined {
  if (typeof env !== "object" || env === null || !("incoming" in env)) {
    return undefined
  }
  const { incoming } = env
  if (typeof incoming !== "object" || incoming === null) return undefined
  if (!("socket" in incoming)) return undefined
  const { socket } = incoming
  if (typeof socket !== "object" || socket === null) return undefined
  if (!("remoteAddress" in socket)) return undefined
  const { remoteAddress } = socket
  return typeof remoteAddress === "string" && remoteAddress.length > 0
    ? remoteAddress
    : undefined
}

// Same resolution as sign-in: the peer, or a configured relay's forwarded address.
function clientAddressOf(
  context: Context<HttpEnv>,
  setup: StaffPasswordSetup,
): string {
  return resolveClientAddress(
    socketPeer(context.env),
    context.req.raw.headers,
    setup.trustedRelays,
  )
}

// A limited answer keeps the generic error envelope and adds Retry-After.
async function answering(
  context: Context<HttpEnv>,
  work: () => Promise<Response>,
): Promise<Response> {
  try {
    return await work()
  } catch (error) {
    if (error instanceof AppError && error.code === "RATE_LIMITED") {
      const response = await onError(error, context)
      response.headers.set("Retry-After", String(CREDENTIAL_WINDOW_SECONDS))
      return response
    }
    throw error
  }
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

  app.post("/v1/auth/change-password", (context) =>
    answering(context, async () => {
      requireOrigin(context.req.header("origin"), setup.config.trustedOrigin)
      const input = await jsonBody(context.req, changePasswordSchema, "body")
      await changeOwnPassword(
        setup.database,
        setup.config,
        context.req.raw.headers,
        input,
        deps,
      )
      return context.body(null, 204)
    }),
  )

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

  app.post("/v1/auth/staff-password-reset", (context) =>
    answering(context, async () => {
      requireOrigin(context.req.header("origin"), setup.config.trustedOrigin)
      await countResetAttempt(
        setup.database,
        setup.config,
        clientAddressOf(context, setup),
        deps,
      )
      const input = await jsonBody(context.req, consumeResetSchema, "body")
      await consumeStaffReset(setup.database, input, deps)
      return context.body(null, 204)
    }),
  )
}
