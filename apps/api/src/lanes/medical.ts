import type { Hono } from "hono"
import type { HttpEnv } from "../lib/http.ts"

export interface MedicalDependencies {
  readonly localAttachmentStorage: boolean
  readonly attachmentRoot?: string
}

// Typed no-op until the medical feature lane registers its routes.
export function registerMedical(
  _app: Hono<HttpEnv>,
  _deps: MedicalDependencies,
): void {}
