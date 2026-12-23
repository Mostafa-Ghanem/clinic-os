import type { Hono } from "hono"
import type { HttpEnv } from "../lib/http.ts"
import type { AuthSetup } from "../modules/auth/routes.ts"
import { registerBillingRoutes } from "../modules/billing/routes.ts"
import { registerCashboxRoutes } from "../modules/cashbox/routes.ts"

export interface BillingDependencies {
  readonly auth?: AuthSetup | undefined
  readonly localAttachmentStorage: boolean
  readonly attachmentRoot?: string
}

// Mounts the billing ledger, receipt, refund and void routes and the cashbox
// routes. Both need the signed-in session, so they register only when auth is
// configured, the same as the other session-guarded routes.
export function registerBilling(
  app: Hono<HttpEnv>,
  deps: BillingDependencies,
): void {
  const auth = deps.auth
  if (auth === undefined) return
  registerBillingRoutes(app, {
    database: auth.database,
    config: auth.config,
  })
  registerCashboxRoutes(app, {
    database: auth.database,
    config: auth.config,
  })
}
