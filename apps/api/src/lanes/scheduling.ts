import type { Hono } from "hono"
import type { HttpEnv } from "../lib/http.ts"

export interface SchedulingDependencies {
  readonly localAttachmentStorage: boolean
  readonly attachmentRoot?: string
}

// Typed no-op until the scheduling feature lane registers its routes.
export function registerScheduling(
  _app: Hono<HttpEnv>,
  _deps: SchedulingDependencies,
): void {}
