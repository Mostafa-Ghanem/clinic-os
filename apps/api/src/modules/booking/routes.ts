import { randomInt } from "node:crypto"
import type { Database } from "@clinic-os/db/db"
import {
  bookingChallengeRequestSchema,
  publicBookingRequestSchema,
  publicClinicSlugSchema,
  publicManageRequestSchema,
  publicSlotsQuerySchema,
} from "@clinic-os/shared/booking"
import type { Context, Hono } from "hono"
import { v7 as uuidv7 } from "uuid"
import { AppError, type HttpEnv, jsonBody, parseInput } from "../../lib/http.ts"
import { type BookingPorts, createBookingService } from "./booking-service.ts"
import { getPublicCatalog, getPublicSlots } from "./catalog-service.ts"
import { holdsOpenChallenge } from "./challenge-service.ts"
import { enforcePublicLimit, resolveBookingClientAddress } from "./limits.ts"
import { createManageService, type ManagePorts } from "./manage.ts"
import { type BotCheckPort, deliverOtp, type SmsPort } from "./otp.ts"
import { lookupPublished, withPublished } from "./scope.ts"

export interface BookingSetup {
  readonly database: Database
  readonly secret: string
  readonly otpSecret: Buffer
  readonly trustedRelays?: ReadonlySet<string>
  readonly sms?: SmsPort
  readonly botCheck?: BotCheckPort
  readonly requireBotCheck?: boolean
  readonly bookingPorts?: BookingPorts
  readonly managePorts?: ManagePorts
  readonly clock?: () => Date
  readonly newId?: () => string
  readonly newCode?: () => string
  readonly bookingCode?: () => string
}

export function socketPeer(env: unknown): string | undefined {
  if (typeof env !== "object" || env === null || !("incoming" in env)) {
    return undefined
  }
  const { incoming } = env
  if (
    typeof incoming !== "object" ||
    incoming === null ||
    !("socket" in incoming)
  ) {
    return undefined
  }
  const { socket } = incoming
  if (typeof socket !== "object" || socket === null) return undefined
  if (!("remoteAddress" in socket)) return undefined
  const { remoteAddress } = socket
  return typeof remoteAddress === "string" && remoteAddress.length > 0
    ? remoteAddress
    : undefined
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

function defaultOtpCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, "0")
}

export function mountBookingRoutes(
  app: Hono<HttpEnv>,
  setup: BookingSetup,
): void {
  // Both checks run at startup, so a missing bot check cannot go unnoticed.
  if (setup.botCheck === undefined) {
    if (setup.requireBotCheck === true)
      throw new Error("A bot check is required but none is configured")
    if (setup.sms !== undefined && setup.sms.synthetic !== true)
      throw new Error("Live SMS requires a bot check")
  }
  const clock = setup.clock ?? (() => new Date())
  const newId = setup.newId ?? uuidv7
  const newCode = setup.newCode ?? defaultOtpCode
  const book = createBookingService({
    clock,
    newId,
    ...(setup.bookingCode === undefined
      ? {}
      : { bookingCode: setup.bookingCode }),
    ...(setup.bookingPorts === undefined ? {} : { ports: setup.bookingPorts }),
  })
  const manage = createManageService({
    clock,
    newId,
    ...(setup.managePorts === undefined ? {} : { ports: setup.managePorts }),
  })
  const base = "/v1/public/clinics/:slug"

  const clientFor = (context: Context<HttpEnv>): string =>
    resolveBookingClientAddress(
      socketPeer(context.env),
      context.req.raw.headers,
      setup.trustedRelays,
    )

  const parseSlug = (raw: string) =>
    parseInput(publicClinicSlugSchema, raw, "path.slug")

  app.get(base, async (context) => {
    context.header("Cache-Control", "no-store")
    const slug = parseSlug(context.req.param("slug"))
    await enforcePublicLimit(setup.database, {
      operation: "read",
      secret: setup.secret,
      client: clientFor(context),
      nowMs: clock().getTime(),
    })
    const catalog = await withPublished(setup.database, slug, (scope) =>
      getPublicCatalog(scope),
    )
    return context.json({ data: catalog })
  })

  app.get(`${base}/slots`, async (context) => {
    context.header("Cache-Control", "no-store")
    const slug = parseSlug(context.req.param("slug"))
    await enforcePublicLimit(setup.database, {
      operation: "read",
      secret: setup.secret,
      client: clientFor(context),
      nowMs: clock().getTime(),
    })
    const query = parseInput(
      publicSlotsQuerySchema,
      parseQuery(context.req.url),
      "query",
    )
    const now = clock().toISOString()
    const slots = await withPublished(setup.database, slug, (scope) =>
      getPublicSlots(scope, query, now),
    )
    return context.json({ data: slots })
  })

  app.post(`${base}/challenges`, async (context) => {
    context.header("Cache-Control", "no-store")
    const slug = parseSlug(context.req.param("slug"))
    const client = clientFor(context)
    const input = await jsonBody(
      context.req,
      bookingChallengeRequestSchema,
      "body",
      16 * 1024,
    )
    await enforcePublicLimit(setup.database, {
      operation: "challenge-client",
      secret: setup.secret,
      client,
      nowMs: clock().getTime(),
    })
    if (setup.botCheck) {
      const botOk = await setup.botCheck.verify({
        ...(input.botToken === undefined ? {} : { token: input.botToken }),
        client,
        slug,
      })
      if (!botOk) throw new AppError("FORBIDDEN")
    }
    // Phone quotas are shared, so an unknown clinic must fail before them.
    await lookupPublished(setup.database, slug)
    await enforcePublicLimit(setup.database, {
      operation: "challenge",
      secret: setup.secret,
      client,
      nowMs: clock().getTime(),
      slug,
      phoneE164: input.phoneE164,
    })
    if (!setup.sms) throw new AppError("INTERNAL_ERROR")
    const response = await deliverOtp(
      setup.database,
      slug,
      input.phoneE164,
      clock().toISOString(),
      { secret: setup.otpSecret, newId, newCode },
      setup.sms,
      newId,
    )
    return context.json({ data: response })
  })

  app.post(`${base}/bookings`, async (context) => {
    context.header("Cache-Control", "no-store")
    const slug = parseSlug(context.req.param("slug"))
    const client = clientFor(context)
    await enforcePublicLimit(setup.database, {
      operation: "booking-management",
      secret: setup.secret,
      client,
      nowMs: clock().getTime(),
    })
    const input = await jsonBody(
      context.req,
      publicBookingRequestSchema,
      "body",
      16 * 1024,
    )
    await enforcePublicLimit(setup.database, {
      operation: "otp-verify",
      secret: setup.secret,
      client,
      nowMs: clock().getTime(),
      slug,
      phoneE164: input.phoneE164,
    })
    // The shared phone quota counts only callers who hold the live challenge.
    // book() repeats the check under a lock and rejects everyone else.
    const holdsChallenge = await withPublished(setup.database, slug, (scope) =>
      holdsOpenChallenge(scope, input, clock().toISOString(), setup.otpSecret),
    )
    if (holdsChallenge) {
      await enforcePublicLimit(setup.database, {
        operation: "otp-verify-phone",
        secret: setup.secret,
        nowMs: clock().getTime(),
        slug,
        phoneE164: input.phoneE164,
      })
    }
    const receipt = await book(setup.database, slug, input, setup.otpSecret)
    return context.json({ data: receipt }, 201)
  })

  app.post(`${base}/manage`, async (context) => {
    context.header("Cache-Control", "no-store")
    const slug = parseSlug(context.req.param("slug"))
    await enforcePublicLimit(setup.database, {
      operation: "booking-management",
      secret: setup.secret,
      client: clientFor(context),
      nowMs: clock().getTime(),
    })
    const input = await jsonBody(
      context.req,
      publicManageRequestSchema,
      "body",
      16 * 1024,
    )
    const receipt = await manage(setup.database, slug, input)
    return context.json({ data: receipt })
  })
}
