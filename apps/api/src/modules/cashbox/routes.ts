import type { Database } from "@clinic-os/db/db"
import { dateSchema, type Id, idSchema } from "@clinic-os/shared/base"
import {
  cashboxCloseSchema,
  cashboxOpenSchema,
  expenseCreateSchema,
} from "@clinic-os/shared/billing"
import type { Permission } from "@clinic-os/shared/permissions"
import type { Handler, Hono } from "hono"
import { v7 as uuidv7 } from "uuid"
import { z } from "zod"
import { type GuardedHandler, requirePermission } from "../../lib/guard.ts"
import { AppError, type HttpEnv, jsonBody, parseInput } from "../../lib/http.ts"
import type { AuthConfig } from "../auth/instance.ts"
import { createCashboxService } from "./service.ts"

export interface CashboxSetup {
  readonly database: Database
  readonly config: AuthConfig
  readonly clock?: () => Date
  readonly newId?: () => Id
}

// Gregorian dates for the planning window only; calendar validity is checked
// by dateSchema after the shape check.
const reportDateSchema = z
  .string()
  .regex(/^20[0-9]{2}-[0-9]{2}-[0-9]{2}$/)
  .pipe(dateSchema)

const openQuerySchema = z.strictObject({ branchId: idSchema })

const reportQuerySchema = z.strictObject({
  branchId: idSchema,
  date: reportDateSchema,
})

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

// Registers the cashbox routes; the billing lane mounts this in T1-28c.
export function registerCashboxRoutes(
  app: Hono<HttpEnv>,
  deps: CashboxSetup,
): void {
  const cashbox = createCashboxService({
    clock: deps.clock ?? (() => new Date()),
    newId: deps.newId ?? (() => uuidv7()),
  })
  const base = "/v1/clinics/:clinicId"

  // Mutations check the exact Origin before the guard reads the session.
  const guarded = (
    permission: Permission,
    mutation: boolean,
    handler: GuardedHandler,
  ): Handler<HttpEnv> => {
    const run = requirePermission(permission, deps, handler)
    return async (context, next) => {
      if (mutation) {
        requireOrigin(context.req.header("origin"), deps.config.trustedOrigin)
      }
      return run(context, next)
    }
  }

  app.get(
    `${base}/cashboxes/open`,
    guarded("billing:read", false, async (context, scope) => {
      const query = parseInput(
        openQuerySchema,
        parseQuery(context.req.url),
        "query",
      )
      return context.json({
        data: await cashbox.current(scope, query.branchId),
      })
    }),
  )

  app.post(
    `${base}/cashboxes`,
    guarded("billing:write", true, async (context, scope) => {
      const input = await jsonBody(context.req, cashboxOpenSchema, "body")
      return context.json({ data: await cashbox.open(scope, input) }, 201)
    }),
  )

  app.post(
    `${base}/cashboxes/:cashboxId/expenses`,
    guarded("billing:write", true, async (context, scope) => {
      const cashboxId = parseInput(
        idSchema,
        context.req.param("cashboxId"),
        "path.cashboxId",
      )
      const input = await jsonBody(context.req, expenseCreateSchema, "body")
      const result = await cashbox.addExpense(scope, cashboxId, input)
      return context.json({ data: result.expense }, result.created ? 201 : 200)
    }),
  )

  app.post(
    `${base}/cashboxes/:cashboxId/close`,
    guarded("billing:write", true, async (context, scope) => {
      const cashboxId = parseInput(
        idSchema,
        context.req.param("cashboxId"),
        "path.cashboxId",
      )
      const input = await jsonBody(context.req, cashboxCloseSchema, "body")
      const result = await cashbox.close(scope, cashboxId, input)
      return context.json({ data: result.cashbox }, 200)
    }),
  )

  app.get(
    `${base}/cashbox-report`,
    guarded("billing:read", false, async (context, scope) => {
      const query = parseInput(
        reportQuerySchema,
        parseQuery(context.req.url),
        "query",
      )
      return context.json({
        data: await cashbox.report(scope, {
          branchId: query.branchId,
          date: query.date,
        }),
      })
    }),
  )
}
