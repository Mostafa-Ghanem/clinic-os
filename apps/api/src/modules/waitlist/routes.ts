import type { Database } from "@clinic-os/db/db"
import { type Id, idSchema } from "@clinic-os/shared/base"
import {
  waitlistCreateSchema,
  waitlistQuerySchema,
  waitlistRespondSchema,
  waitlistViewRequestSchema,
} from "@clinic-os/shared/waitlist"
import type { Hono } from "hono"
import { requirePermission } from "../../lib/guard.ts"
import { type HttpEnv, jsonBody, parseInput } from "../../lib/http.ts"
import type { AuthConfig } from "../auth/instance.ts"
import type { BookingPorts } from "../booking/booking-service.ts"
import {
  limitPatientLink,
  PATIENT_LINK_BODY_BYTES,
} from "../patient-links/public.ts"
import { createWaitlistService } from "./service.ts"

export interface WaitlistSetup {
  readonly database: Database
  readonly config: AuthConfig
  readonly trustedRelays?: ReadonlySet<string>
  readonly clock?: () => Date
  readonly newId?: () => Id
  readonly reserveDeposit?: BookingPorts["reserveDeposit"]
}

export function registerWaitlistRoutes(
  app: Hono<HttpEnv>,
  setup: WaitlistSetup,
): void {
  const clock = setup.clock ?? (() => new Date())
  const waitlist = createWaitlistService({
    secret: setup.config.secret,
    clock,
    ...(setup.newId === undefined ? {} : { newId: setup.newId }),
    ...(setup.reserveDeposit === undefined
      ? {}
      : { reserveDeposit: setup.reserveDeposit }),
  })
  const limits = {
    database: setup.database,
    secret: setup.config.secret,
    clock,
    ...(setup.trustedRelays === undefined
      ? {}
      : { trustedRelays: setup.trustedRelays }),
  }
  const base = "/v1/clinics/:clinicId/waitlist"

  app.post("/v1/public/waitlist/view", async (context) => {
    await limitPatientLink(limits, context)
    const input = await jsonBody(
      context.req,
      waitlistViewRequestSchema,
      "body",
      PATIENT_LINK_BODY_BYTES,
    )
    return context.json({
      data: await waitlist.view(setup.database, input.token),
    })
  })

  app.post("/v1/public/waitlist/respond", async (context) => {
    await limitPatientLink(limits, context)
    const input = await jsonBody(
      context.req,
      waitlistRespondSchema,
      "body",
      PATIENT_LINK_BODY_BYTES,
    )
    return context.json({
      data: await waitlist.respond(setup.database, input),
    })
  })

  app.post(
    base,
    requirePermission("appointments:write", setup, async (context, scope) => {
      const input = await jsonBody(context.req, waitlistCreateSchema, "body")
      return context.json({ data: await waitlist.create(scope, input) }, 201)
    }),
  )

  app.get(
    base,
    requirePermission("appointments:read", setup, async (context, scope) => {
      const query = parseInput(
        waitlistQuerySchema,
        Object.fromEntries(new URL(context.req.url).searchParams),
        "query",
      )
      return context.json(await waitlist.list(scope, query))
    }),
  )

  app.post(
    `${base}/:entryId/cancel`,
    requirePermission("appointments:write", setup, async (context, scope) => {
      const entryId = parseInput(
        idSchema,
        context.req.param("entryId"),
        "path.entryId",
      )
      await waitlist.cancel(scope, entryId)
      return context.body(null, 204)
    }),
  )
}
