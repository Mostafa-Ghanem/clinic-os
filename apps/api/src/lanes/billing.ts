import type { Hono } from "hono"
import type { HttpEnv } from "../lib/http.ts"

export interface BillingDependencies {
  readonly localAttachmentStorage: boolean
  readonly attachmentRoot?: string
}

// Typed no-op until the billing feature lane registers its routes.
export function registerBilling(
  _app: Hono<HttpEnv>,
  _deps: BillingDependencies,
): void {}
