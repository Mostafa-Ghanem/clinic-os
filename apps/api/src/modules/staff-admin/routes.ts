import type { Database } from "@clinic-os/db/db"
import {
  type AdminStaffDto,
  staffPatchSchema,
} from "@clinic-os/shared/administration"
import { type Id, idSchema, pageQuerySchema } from "@clinic-os/shared/base"
import { hasPermission, type Permission } from "@clinic-os/shared/permissions"
import type { Context, Hono } from "hono"
import { v7 as uuidv7 } from "uuid"
import { z } from "zod"
import { AppError, type HttpEnv, jsonBody, parseInput } from "../../lib/http.ts"
import { type TenantContext, withTenant } from "../../lib/tenancy.ts"
import { type AuthConfig, readSession } from "../auth/instance.ts"
import {
  createStaffAdminService,
  type MembershipRow,
  readUserNames,
} from "./service.ts"

export interface StaffAdminSetup {
  readonly database: Database
  readonly config: AuthConfig
  readonly clock?: () => Date
  readonly newId?: () => Id
}

const RETRYABLE_LOCK_SQLSTATES = new Set(["40P01", "40001", "55P03"])

function requireOrigin(
  headerOrigin: string | undefined,
  trustedOrigin: string,
): void {
  if (headerOrigin !== trustedOrigin) {
    throw new AppError("FORBIDDEN")
  }
}

function sqlStateOf(error: unknown): string | undefined {
  const seen = new Set<unknown>()
  let current: unknown = error
  while (
    typeof current === "object" &&
    current !== null &&
    !seen.has(current)
  ) {
    seen.add(current)
    const candidate = current as { code?: unknown; cause?: unknown }
    if (typeof candidate.code === "string") return candidate.code
    current = candidate.cause
  }
  return undefined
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

// Same checks as the permission guard, but the tenant transaction ends when
// `work` returns. The caller then reads names in its own clinic_auth step, so
// the two transactions are never nested.
async function withStaffScope<Result>(
  setup: StaffAdminSetup,
  context: Context<HttpEnv>,
  permission: Permission,
  mutation: boolean,
  work: (scope: TenantContext) => Promise<Result>,
): Promise<Result> {
  if (mutation) {
    requireOrigin(context.req.header("origin"), setup.config.trustedOrigin)
  }
  const session = await setup.database.transaction(async (tx) => {
    await tx.setRole("clinic_auth")
    return readSession(tx, setup.config, context.req.raw.headers)
  })
  if (session === null) throw new AppError("UNAUTHENTICATED")
  try {
    return await withTenant(
      setup.database,
      context.req.param("clinicId") ?? "",
      session.userId,
      async (scope) => {
        if (!hasPermission(scope.role, permission)) {
          throw new AppError("FORBIDDEN")
        }
        return work(scope)
      },
    )
  } catch (error) {
    if (error instanceof AppError) throw error
    const sqlState = sqlStateOf(error)
    if (sqlState !== undefined && RETRYABLE_LOCK_SQLSTATES.has(sqlState)) {
      throw new AppError("CONFLICT")
    }
    throw error
  }
}

function staffView(
  row: MembershipRow,
  names: ReadonlyMap<Id, string>,
): AdminStaffDto {
  return {
    membershipId: row.membershipId,
    userId: row.userId,
    name: names.get(row.userId) ?? "",
    role: row.role,
    active: row.active,
  }
}

export function registerStaffAdminRoutes(
  app: Hono<HttpEnv>,
  setup: StaffAdminSetup,
): void {
  const service = createStaffAdminService({
    clock: setup.clock ?? (() => new Date()),
    newId: setup.newId ?? (() => uuidv7()),
  })
  const base = "/v1/clinics/:clinicId"

  app.get(`${base}/staff`, async (context) => {
    const listed = await withStaffScope(
      setup,
      context,
      "staff:manage",
      false,
      async (scope) => {
        const page = parseInput(
          pageQuerySchema,
          parseQuery(context.req.url),
          "query",
        )
        const result = await service.listStaff(scope, {
          limit: page.pageSize,
          offset: (page.page - 1) * page.pageSize,
        })
        return { ...result, page }
      },
    )
    const names = await readUserNames(
      setup.database,
      listed.rows.map((row) => row.userId),
    )
    return context.json({
      data: listed.rows.map((row) => staffView(row, names)),
      page: listed.page.page,
      pageSize: listed.page.pageSize,
      total: listed.total,
    })
  })

  // Every active member has clinic:read, so the directory carries names only.
  app.get(`${base}/staff-directory`, async (context) => {
    const rows = await withStaffScope(
      setup,
      context,
      "clinic:read",
      false,
      (scope) => service.listDirectory(scope),
    )
    const names = await readUserNames(
      setup.database,
      rows.map((row) => row.userId),
    )
    return context.json({
      data: rows.map((row) => ({
        userId: row.userId,
        name: names.get(row.userId) ?? "",
        active: row.active,
      })),
    })
  })

  app.patch(`${base}/staff/:membershipId`, async (context) => {
    const updated = await withStaffScope(
      setup,
      context,
      "staff:manage",
      true,
      async (scope) => {
        const membershipId = parseInput(
          idSchema,
          context.req.param("membershipId"),
          "path.membershipId",
        )
        const raw = await jsonBody(
          context.req,
          z.record(z.string(), z.unknown()),
          "body",
        )
        // No clinic grants owner: a promotion is a conflict, not a shape error.
        if (raw.action === "role" && raw.role === "owner") {
          throw new AppError("CONFLICT")
        }
        const patch = parseInput(staffPatchSchema, raw, "body")
        return service.patchStaff(scope, membershipId, patch)
      },
    )
    const names = await readUserNames(setup.database, [updated.userId])
    return context.json({ data: staffView(updated, names) })
  })
}
