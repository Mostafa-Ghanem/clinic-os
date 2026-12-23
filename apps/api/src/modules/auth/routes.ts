import { timingSafeEqual } from "node:crypto"
import type { Database, Transaction } from "@clinic-os/db/db"
import { clinics } from "@clinic-os/db/schema/locations"
import { eq } from "drizzle-orm"
import type { Context, Hono } from "hono"
import { z } from "zod"
import { AppError, type HttpEnv, jsonBody } from "../../lib/http.ts"
import { discoverMemberships, withTenant } from "../../lib/tenancy.ts"
import { type AuthConfig, readSession, signIn, terminate } from "./instance.ts"
import { registerOwner } from "./owner.ts"

export interface AuthSetup {
  readonly database: Database
  readonly config: AuthConfig & { readonly bootstrapToken?: string }
  readonly clock?: () => number
}

const registrationSchema = z.strictObject({
  name: z.string().trim().min(1).max(120),
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(12).max(128),
  clinicName: z.string().trim().min(1).max(120),
  clinicSlug: z
    .string()
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
    .min(3)
    .max(63),
})

const signInSchema = z.strictObject({
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(12).max(128),
})

const WINDOW_MS = 15 * 60 * 1000
const MAX_ATTEMPTS = 5
const MAX_KEYS = 1024

function createLimiter(clock: () => number) {
  const attempts = new Map<string, number[]>()
  return (action: "owner-registration" | "sign-in", email: string) => {
    const now = clock()
    for (const [key, timestamps] of attempts) {
      const active = timestamps.filter(
        (timestamp) => timestamp > now - WINDOW_MS,
      )
      if (active.length === 0) attempts.delete(key)
      else attempts.set(key, active)
    }

    const key = `${action}\0${email}`
    const current = attempts.get(key)
    if (current !== undefined && current.length >= MAX_ATTEMPTS) {
      throw new AppError("RATE_LIMITED")
    }
    if (current === undefined && attempts.size >= MAX_KEYS) {
      throw new AppError("RATE_LIMITED")
    }
    attempts.set(key, [...(current ?? []), now])
  }
}

function requireOrigin(context: Context<HttpEnv>, trustedOrigin: string): void {
  if (context.req.header("origin") !== trustedOrigin) {
    throw new AppError("FORBIDDEN")
  }
}

function requireBootstrapToken(
  expectedToken: string | undefined,
  suppliedToken: string | undefined,
): void {
  if (expectedToken === undefined || suppliedToken === undefined) {
    throw new AppError("FORBIDDEN")
  }
  const expected = Buffer.from(expectedToken, "utf8")
  const supplied = Buffer.from(suppliedToken, "utf8")
  const comparable = Buffer.alloc(expected.length)
  supplied.copy(comparable, 0, 0, expected.length)
  const matches = timingSafeEqual(expected, comparable)
  if (
    expected.length === 0 ||
    supplied.length !== expected.length ||
    !matches
  ) {
    throw new AppError("FORBIDDEN")
  }
}

async function withAuthTransaction<Result>(
  setup: AuthSetup,
  run: (tx: Transaction) => Promise<Result>,
): Promise<Result> {
  return setup.database.transaction(async (tx) => {
    await tx.setRole("clinic_auth")
    return run(tx)
  })
}

function appendCookies(context: Context<HttpEnv>, cookies: readonly string[]) {
  for (const cookie of cookies) {
    context.header("Set-Cookie", cookie, { append: true })
  }
}

export function mountAuthRoutes(app: Hono<HttpEnv>, setup: AuthSetup): void {
  const limiter = createLimiter(setup.clock ?? Date.now)

  app.post("/v1/auth/register-owner", async (context) => {
    requireOrigin(context, setup.config.trustedOrigin)
    requireBootstrapToken(
      setup.config.bootstrapToken,
      context.req.header("x-clinic-bootstrap"),
    )
    const input = await jsonBody(context.req, registrationSchema, "body")
    limiter("owner-registration", input.email)
    const result = await registerOwner(setup.database, setup.config, input)
    return context.json({ data: result }, 201)
  })

  app.post("/v1/auth/sign-in", async (context) => {
    requireOrigin(context, setup.config.trustedOrigin)
    const input = await jsonBody(context.req, signInSchema, "body")
    limiter("sign-in", input.email)
    const result = await withAuthTransaction(setup, (tx) =>
      signIn(tx, setup.config, input, context.req.raw.headers),
    )
    appendCookies(context, result.cookies)
    return context.json({ data: { userId: result.userId } })
  })

  app.get("/v1/auth/session", async (context) => {
    const session = await withAuthTransaction(setup, (tx) =>
      readSession(tx, setup.config, context.req.raw.headers),
    )
    if (session === null) throw new AppError("UNAUTHENTICATED")

    const discovered = await discoverMemberships(setup.database, session.userId)
    const memberships = []
    for (const membership of discovered) {
      try {
        const clinicName = await withTenant(
          setup.database,
          membership.clinicId,
          session.userId,
          async ({ orm }) => {
            const [clinic] = await orm
              .select({ name: clinics.name })
              .from(clinics)
              .where(eq(clinics.id, membership.clinicId))
              .limit(1)
            return clinic?.name
          },
        )
        if (clinicName !== undefined) {
          memberships.push({
            clinicId: membership.clinicId,
            clinicName,
            role: membership.role,
          })
        }
      } catch (error) {
        if (error instanceof AppError && error.code === "FORBIDDEN") continue
        throw error
      }
    }
    memberships.sort((left, right) =>
      left.clinicId.localeCompare(right.clinicId),
    )
    return context.json({
      data: {
        userId: session.userId,
        clinicIds: memberships.map((membership) => membership.clinicId),
        memberships,
      },
    })
  })

  app.post("/v1/auth/sign-out", async (context) => {
    requireOrigin(context, setup.config.trustedOrigin)
    const result = await withAuthTransaction(setup, (tx) =>
      terminate(tx, setup.config, context.req.raw.headers),
    )
    appendCookies(context, result.cookies)
    return context.body(null, 204)
  })
}
