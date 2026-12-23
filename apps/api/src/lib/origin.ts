import type { MiddlewareHandler } from "hono"
import { AppError, type HttpEnv } from "./http.ts"

export const MUTATION_METHODS: ReadonlySet<string> = new Set([
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
])

/**
 * Explicit allowlist of non-cookie state-changing routes that do not require
 * a browser Origin header. Every other POST/PUT/PATCH/DELETE route registered
 * in createApp() is rejected with 403 when Origin !== trustedOrigin.
 */
export const ORIGIN_EXEMPT_MUTATION_PATTERNS: readonly RegExp[] = [
  /^\/v1\/callbacks\/messages$/,
  /^\/v1\/public\/clinics\/[^/]+\/(challenges|bookings|manage)$/,
  // Single-purpose patient links: the secret travels in the body, never a cookie.
  /^\/v1\/public\/previsit(\/view)?$/,
  /^\/v1\/public\/waitlist\/(view|respond)$/,
]

export function isOriginExemptMutation(
  method: string,
  pathname: string,
): boolean {
  if (!MUTATION_METHODS.has(method.toUpperCase())) return true
  return ORIGIN_EXEMPT_MUTATION_PATTERNS.some((pattern) =>
    pattern.test(pathname),
  )
}

export function requireOrigin(
  headerOrigin: string | undefined,
  trustedOrigin: string,
): void {
  if (headerOrigin !== trustedOrigin) {
    throw new AppError("FORBIDDEN")
  }
}

export function centralOriginGuard(
  trustedOrigin: string,
): MiddlewareHandler<HttpEnv> {
  return async (context, next) => {
    if (!isOriginExemptMutation(context.req.method, context.req.path)) {
      requireOrigin(context.req.header("origin"), trustedOrigin)
    }
    await next()
  }
}
