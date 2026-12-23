import type { Database } from "@clinic-os/db/db"
import { type Id, idSchema, pageQuerySchema } from "@clinic-os/shared/base"
import {
  previsitReviewSchema,
  previsitSubmitRequestSchema,
  previsitViewRequestSchema,
} from "@clinic-os/shared/previsit"
import type { Hono } from "hono"
import { requirePermission } from "../../lib/guard.ts"
import { type HttpEnv, jsonBody, parseInput } from "../../lib/http.ts"
import type { AuthConfig } from "../auth/instance.ts"
import {
  limitPatientLink,
  PATIENT_LINK_BODY_BYTES,
} from "../patient-links/public.ts"
import { createPrevisitService } from "./service.ts"

export interface PrevisitSetup {
  readonly database: Database
  readonly config: AuthConfig
  readonly trustedRelays?: ReadonlySet<string>
  readonly clock?: () => Date
  readonly newId?: () => Id
}

export function registerPrevisitRoutes(
  app: Hono<HttpEnv>,
  setup: PrevisitSetup,
): void {
  const clock = setup.clock ?? (() => new Date())
  const previsit = createPrevisitService({
    clock,
    ...(setup.newId === undefined ? {} : { newId: setup.newId }),
  })
  const limits = {
    database: setup.database,
    secret: setup.config.secret,
    clock,
    ...(setup.trustedRelays === undefined
      ? {}
      : { trustedRelays: setup.trustedRelays }),
  }
  const base = "/v1/clinics/:clinicId"

  app.post("/v1/public/previsit/view", async (context) => {
    await limitPatientLink(limits, context)
    const input = await jsonBody(
      context.req,
      previsitViewRequestSchema,
      "body",
      PATIENT_LINK_BODY_BYTES,
    )
    return context.json({
      data: await previsit.view(setup.database, input.token),
    })
  })

  app.post("/v1/public/previsit", async (context) => {
    await limitPatientLink(limits, context)
    const input = await jsonBody(
      context.req,
      previsitSubmitRequestSchema,
      "body",
      PATIENT_LINK_BODY_BYTES,
    )
    return context.json({
      data: await previsit.submit(setup.database, input),
    })
  })

  app.post(
    `${base}/appointments/:appointmentId/previsit-form`,
    requirePermission("appointments:write", setup, async (context, scope) => {
      const appointmentId = parseInput(
        idSchema,
        context.req.param("appointmentId"),
        "path.appointmentId",
      )
      return context.json(
        { data: await previsit.issue(scope, appointmentId) },
        201,
      )
    }),
  )

  app.get(
    `${base}/appointments/:appointmentId/previsit-form`,
    requirePermission("patients:read", setup, async (context, scope) => {
      const appointmentId = parseInput(
        idSchema,
        context.req.param("appointmentId"),
        "path.appointmentId",
      )
      return context.json({
        data: await previsit.read(scope, appointmentId),
      })
    }),
  )

  app.get(
    `${base}/previsit-forms`,
    requirePermission("patients:read", setup, async (context, scope) => {
      const query = parseInput(
        pageQuerySchema,
        Object.fromEntries(new URL(context.req.url).searchParams),
        "query",
      )
      return context.json(
        await previsit.pending(scope, query.page, query.pageSize),
      )
    }),
  )

  app.post(
    `${base}/previsit-forms/:formId/review`,
    requirePermission("patients:write", setup, async (context, scope) => {
      const formId = parseInput(
        idSchema,
        context.req.param("formId"),
        "path.formId",
      )
      const input = await jsonBody(context.req, previsitReviewSchema, "body")
      return context.json({
        data: await previsit.review(scope, formId, input),
      })
    }),
  )
}
