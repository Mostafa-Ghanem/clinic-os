import type { Database } from "@clinic-os/db/db"
import {
  hasPermission,
  type Permission,
  permissionSchema,
} from "@clinic-os/shared/permissions"
import type { Context, Handler } from "hono"
import { type AuthConfig, readSession } from "../modules/auth/instance.ts"
import { AppError, type HttpEnv } from "./http.ts"
import { type TenantContext, withTenant } from "./tenancy.ts"

export interface GuardDependencies {
  readonly database: Database
  readonly config: AuthConfig
}

export type GuardedHandler<Path extends string = string> = (
  context: Context<HttpEnv, Path>,
  scope: TenantContext,
) => Response | Promise<Response>

const RETRYABLE_LOCK_SQLSTATES = new Set(["40P01", "40001", "55P03"])

function extractSqlState(error: unknown): string | undefined {
  const seen = new Set<unknown>()
  let current: unknown = error
  while (
    typeof current === "object" &&
    current !== null &&
    !seen.has(current)
  ) {
    seen.add(current)
    const candidate = current as { code?: unknown; cause?: unknown }
    if (typeof candidate.code === "string") {
      return candidate.code
    }
    current = candidate.cause
  }
  return undefined
}

export function requirePermission<Path extends string = string>(
  permission: Permission,
  deps: GuardDependencies,
  handler: GuardedHandler<Path>,
): Handler<HttpEnv, Path> {
  const requiredPermission = permissionSchema.parse(permission)

  return async (context) => {
    const session = await deps.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      return readSession(tx, deps.config, context.req.raw.headers)
    })
    if (session === null) {
      throw new AppError("UNAUTHENTICATED")
    }

    const clinicId = context.req.param("clinicId") ?? ""

    try {
      return await withTenant(
        deps.database,
        clinicId,
        session.userId,
        async (scope) => {
          if (!hasPermission(scope.role, requiredPermission)) {
            throw new AppError("FORBIDDEN")
          }
          return await handler(context, scope)
        },
      )
    } catch (error) {
      if (error instanceof AppError) {
        throw error
      }
      const sqlState = extractSqlState(error)
      if (sqlState !== undefined && RETRYABLE_LOCK_SQLSTATES.has(sqlState)) {
        throw new AppError("CONFLICT")
      }
      throw error
    }
  }
}
