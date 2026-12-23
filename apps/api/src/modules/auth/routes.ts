import { timingSafeEqual } from "node:crypto"
import type { Database, Transaction } from "@clinic-os/db/db"
import { clinics } from "@clinic-os/db/schema/locations"
import { idSchema } from "@clinic-os/shared/base"
import { eq } from "drizzle-orm"
import type { Context, Hono, MiddlewareHandler } from "hono"
import { z } from "zod"
import { requirePermission } from "../../lib/guard.ts"
import { AppError, type HttpEnv, jsonBody } from "../../lib/http.ts"
import { discoverMemberships, withTenant } from "../../lib/tenancy.ts"
import { type AuthConfig, readSession, signIn, terminate } from "./instance.ts"
import {
  acceptStaffInvite,
  INVITATION_ROLES,
  issueStaffInvite,
} from "./invite.ts"
import { registerOwner } from "./owner.ts"
import {
  claimBootstrapToken,
  countInviteStart,
  countSignInAttempt,
  resolveClientAddress,
} from "./sign-in-limit.ts"

export interface AuthSetup {
  readonly database: Database
  readonly config: AuthConfig & { readonly bootstrapToken?: string }
  readonly clock?: () => number
  readonly trustedRelays?: ReadonlySet<string>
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

const staffInvitationSchema = z.strictObject({
  email: z.string().max(254),
  role: z.enum(INVITATION_ROLES),
})

const acceptInvitationSchema = z
  .strictObject({
    clinicId: idSchema,
    token: z.string().max(64),
    name: z.string().trim().min(1).max(120).optional(),
    password: z.string().min(12).max(128).optional(),
  })
  .superRefine((value, context) => {
    if ((value.name === undefined) !== (value.password === undefined)) {
      context.addIssue({
        code: "custom",
        path: [value.name === undefined ? "name" : "password"],
      })
    }
  })

const WINDOW_MS = 15 * 60 * 1000
const MAX_ATTEMPTS = 5
// Table bound: total live keys across all peers.
const MAX_KEYS = 1024
// Per-peer cap, always below MAX_KEYS so one peer cannot fill the table alone.
const MAX_KEYS_PER_OWNER = 256

export type LimiterAction = "owner-registration" | "sign-in"

interface LimiterEntry {
  readonly owner: string
  attempts: number[]
}

// `owner` is the socket peer. A new key is refused only when that owner holds
// MAX_KEYS_PER_OWNER keys. When the table is full, the oldest key of another
// owner is evicted, so a new peer is never refused because of other peers, and
// a peer never evicts its own keys (no limit reset by flooding).
export function createLimiter(clock: () => number) {
  const entries = new Map<string, LimiterEntry>()

  function evictOther(requester: string): boolean {
    let victimKey: string | undefined
    let victim: LimiterEntry | undefined
    for (const [key, entry] of entries) {
      if (entry.owner === requester) continue
      if (victim === undefined || isBetterVictim(entry, victim)) {
        victimKey = key
        victim = entry
      }
    }
    if (victimKey === undefined) return false
    entries.delete(victimKey)
    return true
  }

  return {
    attempt(action: LimiterAction, subject: string, owner: string): void {
      const now = clock()
      for (const [key, entry] of entries) {
        const active = entry.attempts.filter(
          (timestamp) => timestamp > now - WINDOW_MS,
        )
        if (active.length === 0) entries.delete(key)
        else entry.attempts = active
      }

      const key = `${action}\0${subject}`
      const current = entries.get(key)
      if (current !== undefined) {
        if (current.attempts.length >= MAX_ATTEMPTS) {
          throw new AppError("RATE_LIMITED")
        }
        current.attempts.push(now)
        return
      }

      let owned = 0
      for (const entry of entries.values()) {
        if (entry.owner === owner) owned += 1
      }
      if (owned >= MAX_KEYS_PER_OWNER) {
        throw new AppError("RATE_LIMITED")
      }
      if (entries.size >= MAX_KEYS && !evictOther(owner)) {
        throw new AppError("RATE_LIMITED")
      }
      entries.set(key, { owner, attempts: [now] })
    },
    size: (): number => entries.size,
  }
}

// Prefer unsaturated keys, then the least recently used.
function isBetterVictim(
  candidate: LimiterEntry,
  victim: LimiterEntry,
): boolean {
  const candidateSaturated = candidate.attempts.length >= MAX_ATTEMPTS
  const victimSaturated = victim.attempts.length >= MAX_ATTEMPTS
  if (candidateSaturated !== victimSaturated) return !candidateSaturated
  return lastAttempt(candidate) < lastAttempt(victim)
}

function lastAttempt(entry: LimiterEntry): number {
  return entry.attempts[entry.attempts.length - 1] ?? 0
}

function requireOrigin(context: Context<HttpEnv>, trustedOrigin: string): void {
  if (context.req.header("origin") !== trustedOrigin) {
    throw new AppError("FORBIDDEN")
  }
}

function originGuard(trustedOrigin: string): MiddlewareHandler<HttpEnv> {
  return async (context, next) => {
    requireOrigin(context, trustedOrigin)
    await next()
  }
}

// The immediate socket peer, or undefined when the server exposes none.
function socketPeer(env: unknown): string | undefined {
  if (typeof env !== "object" || env === null || !("incoming" in env)) {
    return undefined
  }
  const { incoming } = env
  if (typeof incoming !== "object" || incoming === null) return undefined
  if (!("socket" in incoming)) return undefined
  const { socket } = incoming
  if (typeof socket !== "object" || socket === null) return undefined
  if (!("remoteAddress" in socket)) return undefined
  const { remoteAddress } = socket
  return typeof remoteAddress === "string" && remoteAddress.length > 0
    ? remoteAddress
    : undefined
}

function clientAddressOf(context: Context<HttpEnv>, setup: AuthSetup): string {
  return resolveClientAddress(
    socketPeer(context.env),
    context.req.raw.headers,
    setup.trustedRelays,
  )
}

function requireBootstrapToken(
  expectedToken: string | undefined,
  suppliedToken: string | undefined,
): string {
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
  return expectedToken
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
  const guardDeps = { database: setup.database, config: setup.config }

  app.post("/v1/auth/register-owner", async (context) => {
    requireOrigin(context, setup.config.trustedOrigin)
    const token = requireBootstrapToken(
      setup.config.bootstrapToken,
      context.req.header("x-clinic-bootstrap"),
    )
    const input = await jsonBody(context.req, registrationSchema, "body")
    const client = clientAddressOf(context, setup)
    limiter.attempt("owner-registration", input.email, client)
    const result = await registerOwner(
      setup.database,
      setup.config,
      input,
      (tx) =>
        claimBootstrapToken(tx, {
          secret: setup.config.secret,
          token,
          nowMs: (setup.clock ?? Date.now)(),
        }),
    )
    return context.json({ data: result }, 201)
  })

  app.post("/v1/auth/sign-in", async (context) => {
    requireOrigin(context, setup.config.trustedOrigin)
    const input = await jsonBody(context.req, signInSchema, "body")
    const client = clientAddressOf(context, setup)
    const allowed = await withAuthTransaction(setup, (tx) =>
      countSignInAttempt(tx, {
        secret: setup.config.secret,
        email: input.email,
        client,
        nowMs: (setup.clock ?? Date.now)(),
      }),
    )
    if (!allowed) throw new AppError("RATE_LIMITED")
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

  app.post(
    "/v1/clinics/:clinicId/staff-invitations",
    originGuard(setup.config.trustedOrigin),
    requirePermission("staff:invite", guardDeps, async (context, scope) => {
      const input = await jsonBody(context.req, staffInvitationSchema, "body")
      const result = await issueStaffInvite(scope, input)
      return context.json({ data: result }, 201)
    }),
  )

  app.post(
    "/v1/auth/accept-invite",
    originGuard(setup.config.trustedOrigin),
    async (context) => {
      const input = await jsonBody(context.req, acceptInvitationSchema, "body")
      const client = clientAddressOf(context, setup)
      const allowed = await withAuthTransaction(setup, (tx) =>
        countInviteStart(tx, {
          secret: setup.config.secret,
          clinicId: input.clinicId,
          client,
          nowMs: (setup.clock ?? Date.now)(),
        }),
      )
      if (!allowed) throw new AppError("RATE_LIMITED")
      const result = await acceptStaffInvite(
        setup.database,
        setup.config,
        input,
        context.req.raw.headers,
      )
      return context.json({ data: result }, 200)
    },
  )
}
