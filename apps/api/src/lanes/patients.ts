import type { Hono } from "hono"
import type { HttpEnv } from "../lib/http.ts"

export interface PatientsDependencies {
  readonly localAttachmentStorage: boolean
  readonly attachmentRoot?: string
}

// Typed no-op until the patients feature lane registers its routes.
export function registerPatients(
  _app: Hono<HttpEnv>,
  _deps: PatientsDependencies,
): void {}
