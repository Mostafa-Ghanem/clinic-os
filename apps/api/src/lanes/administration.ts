import type { Hono } from "hono"
import type { HttpEnv } from "../lib/http.ts"

export type AdministrationDependencies = Readonly<Record<string, never>>

export function registerAdministration(
  _app: Hono<HttpEnv>,
  _deps: AdministrationDependencies,
): void {}
