import { randomUUID } from "node:crypto"
import {
  ERROR_MESSAGE_KEYS,
  type ErrorCode,
  type ErrorDetail,
  type ErrorEnvelope,
} from "@clinic-os/shared/base"
import type {
  ErrorHandler,
  HonoRequest,
  MiddlewareHandler,
  NotFoundHandler,
} from "hono"
import type { z } from "zod"

type ApiStatus = 400 | 401 | 403 | 404 | 409 | 410 | 429 | 500

const STATUS_BY_CODE = {
  VALIDATION_ERROR: 400,
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  INVITE_UNAVAILABLE: 410,
  RATE_LIMITED: 429,
  INTERNAL_ERROR: 500,
} as const satisfies Record<ErrorCode, ApiStatus>

export interface HttpEnv {
  Variables: { requestId: string }
}

export interface RequestLogEntry {
  requestId: string
  method: string
  status: number
  elapsedMs: number
}

export type RequestLogger = (entry: RequestLogEntry) => void

export class AppError extends Error {
  readonly code: ErrorCode
  readonly status: ApiStatus
  readonly messageKey: string
  readonly details?: ErrorDetail[]

  constructor(code: ErrorCode, details?: ErrorDetail[]) {
    super(code)
    this.name = "AppError"
    this.code = code
    this.status = STATUS_BY_CODE[code]
    this.messageKey = ERROR_MESSAGE_KEYS[code]
    if (details !== undefined) this.details = details
  }
}

export function parseInput<Schema extends z.ZodType>(
  schema: Schema,
  input: unknown,
  prefix: string,
): z.output<Schema> {
  const result = schema.safeParse(input)
  if (result.success) return result.data

  const details = result.error.issues.map((issue) => {
    const fieldPath = issue.path.map(String).join(".")
    return {
      path: fieldPath ? `${prefix}.${fieldPath}` : prefix,
      code: issue.code,
    }
  })
  throw new AppError("VALIDATION_ERROR", details)
}

export const DEFAULT_MAX_JSON_BYTES = 64 * 1024

async function readBoundedText(
  request: Request,
  maxBytes: number,
): Promise<string | undefined> {
  const lengthHeader = request.headers.get("content-length")
  if (lengthHeader !== null) {
    const declared = Number(lengthHeader)
    if (Number.isFinite(declared) && declared > maxBytes) {
      return undefined
    }
  }
  const reader = request.body?.getReader()
  if (reader === undefined) return ""
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel()
        return undefined
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  return Buffer.concat(chunks, total).toString("utf8")
}

export async function jsonBody<Schema extends z.ZodType>(
  request: HonoRequest,
  schema: Schema,
  prefix: string,
  maxBytes: number = DEFAULT_MAX_JSON_BYTES,
): Promise<z.output<Schema>> {
  const mediaType = request
    .header("content-type")
    ?.split(";", 1)[0]
    ?.trim()
    .toLowerCase()
  if (mediaType !== "application/json") throw new AppError("VALIDATION_ERROR")

  let raw: string | undefined
  try {
    raw = await readBoundedText(request.raw, maxBytes)
  } catch {
    throw new AppError("VALIDATION_ERROR")
  }
  if (raw === undefined) throw new AppError("VALIDATION_ERROR")

  let input: unknown
  try {
    input = JSON.parse(raw)
  } catch {
    throw new AppError("VALIDATION_ERROR")
  }
  return parseInput(schema, input, prefix)
}

export function requestContext(
  logger: RequestLogger,
  generateId: () => string = randomUUID,
  clock: () => number = performance.now,
): MiddlewareHandler<HttpEnv> {
  return async (context, next) => {
    const requestId = generateId()
    const startedAt = clock()
    context.set("requestId", requestId)
    context.header("X-Request-Id", requestId)
    context.header("Cache-Control", "no-store")

    try {
      await next()
    } finally {
      const elapsed = clock() - startedAt
      logger({
        requestId,
        method: context.req.method,
        status: context.res.status,
        elapsedMs: Number.isFinite(elapsed) ? Math.max(0, elapsed) : 0,
      })
    }
  }
}

// The API serves data only, so nothing in a response may load, run or be
// framed. HSTS is sent only when the deployment itself uses HTTPS.
export function safeHeaders(https: boolean): MiddlewareHandler<HttpEnv> {
  return async (context, next) => {
    context.header("X-Content-Type-Options", "nosniff")
    context.header("X-Frame-Options", "DENY")
    context.header("Referrer-Policy", "no-referrer")
    context.header("Cross-Origin-Resource-Policy", "same-origin")
    context.header(
      "Content-Security-Policy",
      "default-src 'none'; frame-ancestors 'none'",
    )
    if (https) context.header("Strict-Transport-Security", "max-age=31536000")
    await next()
  }
}

export const onError: ErrorHandler<HttpEnv> = (error, context) => {
  const appError =
    error instanceof AppError ? error : new AppError("INTERNAL_ERROR")
  const requestId = context.get("requestId")
  context.header("X-Request-Id", requestId)
  context.header("Cache-Control", "no-store")

  const body: ErrorEnvelope = {
    error: {
      code: appError.code,
      messageKey: appError.messageKey,
      requestId,
      ...(appError.details === undefined ? {} : { details: appError.details }),
    },
  }
  return context.json(body, appError.status)
}

export const notFound: NotFoundHandler<HttpEnv> = (context) =>
  onError(new AppError("NOT_FOUND"), context)
