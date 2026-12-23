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
import { enforcePublicLimit, resolveBookingClientAddress } from "./limits.ts"
import { createManageService, type ManagePorts } from "./manage.ts"
import { deliverOtp, type SmsPort } from "./otp.ts"
import { withPublished } from "./scope.ts"

export interface BookingSetup {
  readonly database: Database
  readonly secret: string
  readonly otpSecret: Buffer
  readonly trustedRelays?: ReadonlySet<string>
  readonly sms?: SmsPort
  readonly bookingPorts?: BookingPorts
  readonly managePorts?: ManagePorts
  readonly clock?: () => Date
  readonly newId?: () => string
  readonly newCode?: () => string
  readonly bookingCode?: () => string
}

function socketPeer(env: unknown): string | undefined {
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
    const input = await jsonBody(
      context.req,
      bookingChallengeRequestSchema,
      "body",
    )
    await enforcePublicLimit(setup.database, {
      operation: "challenge",
      secret: setup.secret,
      client: clientFor(context),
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
    await enforcePublicLimit(setup.database, {
      operation: "booking-management",
      secret: setup.secret,
      client: clientFor(context),
      nowMs: clock().getTime(),
    })
    const input = await jsonBody(
      context.req,
      publicBookingRequestSchema,
      "body",
    )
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
    const input = await jsonBody(context.req, publicManageRequestSchema, "body")
    const receipt = await manage(setup.database, slug, input)
    return context.json({ data: receipt })
  })
}
