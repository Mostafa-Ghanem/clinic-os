import { randomInt } from "node:crypto"
import type { Database } from "@clinic-os/db/db"
import { idSchema, pageQuerySchema } from "@clinic-os/shared/base"
import {
  billingPatientQuerySchema,
  chargeCreateSchema,
  paymentCreateSchema,
  refundCreateSchema,
  voidCreateSchema,
} from "@clinic-os/shared/billing"
import type { Permission } from "@clinic-os/shared/permissions"
import type { Handler, Hono } from "hono"
import { v7 as uuidv7 } from "uuid"
import { type GuardedHandler, requirePermission } from "../../lib/guard.ts"
import { AppError, type HttpEnv, jsonBody, parseInput } from "../../lib/http.ts"
import type { AuthConfig } from "../auth/instance.ts"
import {
  createReversalService,
  mapReversalDbError,
} from "./reversal-service.ts"
import {
  createBillingService,
  findChargeByRequestKey,
  findPaymentByRequestKey,
  mapBillingDbError,
} from "./service.ts"

export interface BillingSetup {
  readonly database: Database
  readonly config: AuthConfig
  readonly clock?: () => Date
  readonly newId?: () => string
  readonly receiptNumber?: () => string
}

const RECEIPT_ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ"
const RECEIPT_RANDOM_LEN = 12

export function defaultReceiptNumber(): string {
  let suffix = ""
  for (let i = 0; i < RECEIPT_RANDOM_LEN; i += 1) {
    suffix += RECEIPT_ALPHABET[randomInt(0, RECEIPT_ALPHABET.length)]
  }
  return `R-${suffix}`
}

function requireOrigin(
  headerOrigin: string | undefined,
  trustedOrigin: string,
): void {
  if (headerOrigin !== trustedOrigin) {
    throw new AppError("FORBIDDEN")
  }
}

function parseQuery(url: string): Record<string, string> {
  const query: Record<string, string> = {}
  for (const [key, value] of new URL(url).searchParams) {
    if (Object.hasOwn(query, key)) {
      throw new AppError("VALIDATION_ERROR", [
        { path: `query.${key}`, code: "duplicate" },
      ])
    }
    query[key] = value
  }
  return query
}

export function registerBillingRoutes(
  app: Hono<HttpEnv>,
  deps: BillingSetup,
): void {
  const clock = deps.clock ?? (() => new Date())
  const newId = deps.newId ?? (() => uuidv7())
  const receiptNumber = deps.receiptNumber ?? defaultReceiptNumber

  const billing = createBillingService({ clock, newId, receiptNumber })
  const reversals = createReversalService({ clock, newId })

  const guarded = (
    permission: Permission,
    mutation: boolean,
    handler: GuardedHandler,
  ): Handler<HttpEnv> => {
    const run = requirePermission(permission, deps, handler)
    return async (context, next) => {
      context.header("Cache-Control", "no-store")
      if (mutation) {
        requireOrigin(context.req.header("origin"), deps.config.trustedOrigin)
      }
      try {
        return await run(context, next)
      } catch (error) {
        const mappedBilling = mapBillingDbError(error)
        if (mappedBilling !== error) throw mappedBilling
        const mappedReversal = mapReversalDbError(error)
        if (mappedReversal !== error) throw mappedReversal
        throw error
      }
    }
  }

  const base = "/v1/clinics/:clinicId"
  const patientBase = `${base}/patients/:patientId`

  app.get(
    `${base}/billing/patients`,
    guarded("billing:read", false, async (context, scope) => {
      const query = parseInput(
        billingPatientQuerySchema,
        parseQuery(context.req.url),
        "query",
      )
      return context.json(await billing.searchPatients(scope, query))
    }),
  )

  app.get(
    `${patientBase}/billing`,
    guarded("billing:read", false, async (context, scope) => {
      const patientId = parseInput(
        idSchema,
        context.req.param("patientId"),
        "path.patientId",
      )
      const page = parseInput(
        pageQuerySchema,
        parseQuery(context.req.url),
        "query",
      )
      return context.json({
        data: await billing.listLedger(scope, patientId, page),
      })
    }),
  )

  app.get(
    `${patientBase}/payments/:paymentId/receipt`,
    guarded("billing:read", false, async (context, scope) => {
      const patientId = parseInput(
        idSchema,
        context.req.param("patientId"),
        "path.patientId",
      )
      const paymentId = parseInput(
        idSchema,
        context.req.param("paymentId"),
        "path.paymentId",
      )
      return context.json({
        data: await billing.getReceipt(scope, patientId, paymentId),
      })
    }),
  )

  app.post(
    `${patientBase}/charges`,
    guarded("billing:write", true, async (context, scope) => {
      const patientId = parseInput(
        idSchema,
        context.req.param("patientId"),
        "path.patientId",
      )
      const input = await jsonBody(context.req, chargeCreateSchema, "body")
      const existed =
        (await findChargeByRequestKey(
          scope,
          scope.userId,
          input.requestKey,
        )) !== undefined
      const data = await billing.createCharge(scope, patientId, input)
      return context.json({ data }, existed ? 200 : 201)
    }),
  )

  app.post(
    `${patientBase}/payments`,
    guarded("billing:write", true, async (context, scope) => {
      const patientId = parseInput(
        idSchema,
        context.req.param("patientId"),
        "path.patientId",
      )
      const input = await jsonBody(context.req, paymentCreateSchema, "body")
      const existed =
        (await findPaymentByRequestKey(
          scope,
          scope.userId,
          input.requestKey,
        )) !== undefined
      const data = await billing.createPayment(scope, patientId, input)
      return context.json({ data }, existed ? 200 : 201)
    }),
  )

  app.post(
    `${patientBase}/payments/:paymentId/refunds`,
    guarded("billing:write", true, async (context, scope) => {
      const patientId = parseInput(
        idSchema,
        context.req.param("patientId"),
        "path.patientId",
      )
      const paymentId = parseInput(
        idSchema,
        context.req.param("paymentId"),
        "path.paymentId",
      )
      const input = await jsonBody(context.req, refundCreateSchema, "body")
      const result = await reversals.createRefund(
        scope,
        patientId,
        paymentId,
        input,
      )
      return context.json({ data: result.data }, result.created ? 201 : 200)
    }),
  )

  app.post(
    `${patientBase}/charges/:chargeId/voids`,
    guarded("billing:write", true, async (context, scope) => {
      const patientId = parseInput(
        idSchema,
        context.req.param("patientId"),
        "path.patientId",
      )
      const chargeId = parseInput(
        idSchema,
        context.req.param("chargeId"),
        "path.chargeId",
      )
      const input = await jsonBody(context.req, voidCreateSchema, "body")
      const result = await reversals.createVoid(
        scope,
        patientId,
        chargeId,
        input,
      )
      return context.json({ data: result.data }, result.created ? 201 : 200)
    }),
  )
}
