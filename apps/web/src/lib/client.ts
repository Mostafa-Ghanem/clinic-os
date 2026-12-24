import type { Locale, TranslationKey } from "@clinic-os/i18n"
import {
  dateSchema,
  type ErrorCode,
  type ErrorDetail,
  errorEnvelopeSchema,
  MAX_MONEY_PIASTRES,
} from "@clinic-os/shared/base"

const CAIRO_TIME_ZONE = "Africa/Cairo"
const NON_ASCII_DIGIT_PATTERN = /[\u0660-\u0669\u06F0-\u06F9]/g
const EGP_INPUT_PATTERN = /^([0-9]+)(?:\.([0-9]{1,2}))?$/
const CALENDAR_DATE_PATTERN = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/
const DECIMAL_LITERAL_PATTERN = /^-?[0-9]+(?:\.[0-9]+)?$/
const MAX_MONEY_BIGINT = BigInt(MAX_MONEY_PIASTRES)

const ERROR_TRANSLATION_KEYS: Readonly<Record<ErrorCode, TranslationKey>> =
  Object.freeze({
    VALIDATION_ERROR: "errors.validation",
    UNAUTHENTICATED: "errors.unauthenticated",
    FORBIDDEN: "errors.forbidden",
    NOT_FOUND: "errors.notFound",
    CONFLICT: "errors.conflict",
    INVITE_UNAVAILABLE: "errors.inviteUnavailable",
    RATE_LIMITED: "errors.rateLimited",
    INTERNAL_ERROR: "errors.internal",
  })

export interface ResponseSchema<T> {
  parse(input: unknown): T
}

export interface ApiRequestOptions {
  method?: string | undefined
  body?: unknown
  signal?: AbortSignal | undefined
}

export class ApiError extends Error {
  readonly status: number
  readonly code: ErrorCode
  readonly messageKey: TranslationKey
  readonly details: readonly ErrorDetail[] | undefined

  constructor(
    status: number,
    code: ErrorCode,
    messageKey: TranslationKey,
    details?: readonly ErrorDetail[],
  ) {
    super(messageKey)
    this.name = "ApiError"
    this.status = status
    this.code = code
    this.messageKey = messageKey
    this.details = details
  }
}

function internalApiError(status: number): ApiError {
  return new ApiError(status, "INTERNAL_ERROR", "errors.internal")
}

function isAbortError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "name" in error &&
    error.name === "AbortError"
  )
}

async function readJsonBody(response: Response): Promise<unknown> {
  try {
    return await response.json()
  } catch (error: unknown) {
    if (isAbortError(error)) {
      throw error
    }
    throw internalApiError(response.status)
  }
}

export function apiRequest(
  path: string,
  schema: null,
  options?: ApiRequestOptions,
): Promise<undefined>
export function apiRequest<T>(
  path: string,
  schema: ResponseSchema<T>,
  options?: ApiRequestOptions,
): Promise<T>
export async function apiRequest<T>(
  path: string,
  schema: ResponseSchema<T> | null,
  options?: ApiRequestOptions,
): Promise<T | undefined> {
  if (!path.startsWith("/v1/")) {
    throw new Error("Invalid API path")
  }

  const init: RequestInit = { credentials: "same-origin" }
  if (options?.method !== undefined) {
    init.method = options.method
  }
  if (options?.signal !== undefined) {
    init.signal = options.signal
  }
  if (options?.body !== undefined) {
    if (options.body instanceof Blob) {
      if (options.body.type.trim() === "") {
        throw new Error("Missing content type")
      }
      init.headers = { "Content-Type": options.body.type }
      init.body = options.body
    } else {
      init.headers = { "Content-Type": "application/json" }
      init.body = JSON.stringify(options.body)
    }
  }

  let response: Response
  try {
    response = await fetch(path, init)
  } catch (error: unknown) {
    if (isAbortError(error)) {
      throw error
    }
    throw internalApiError(0)
  }

  if (!response.ok) {
    const raw = await readJsonBody(response)
    const parsed = errorEnvelopeSchema.safeParse(raw)
    if (!parsed.success) {
      throw internalApiError(response.status)
    }
    const { code, details } = parsed.data.error
    throw new ApiError(
      response.status,
      code,
      ERROR_TRANSLATION_KEYS[code],
      details,
    )
  }

  if (schema === null) {
    if (response.status === 204) {
      return undefined
    }
    throw internalApiError(response.status)
  }

  if (response.status === 204) {
    throw internalApiError(response.status)
  }

  const raw = await readJsonBody(response)
  try {
    return schema.parse(raw)
  } catch {
    throw internalApiError(response.status)
  }
}

export function toAsciiDigits(text: string): string {
  return text.replace(NON_ASCII_DIGIT_PATTERN, (char) => {
    const code = char.charCodeAt(0)
    return String(code >= 0x06f0 ? code - 0x06f0 : code - 0x0660)
  })
}

export function parseEgp(text: string): number | null {
  const normalized = toAsciiDigits(text.trim()).replaceAll("\u066B", ".")
  const match = EGP_INPUT_PATTERN.exec(normalized)
  if (match === null) {
    return null
  }

  const wholePart = match[1]
  if (wholePart === undefined) {
    return null
  }
  const fractionPart = (match[2] ?? "").padEnd(2, "0")
  const piastres = BigInt(wholePart) * 100n + BigInt(fractionPart)
  if (piastres > MAX_MONEY_BIGINT) {
    return null
  }

  return Number(piastres)
}

function isStringNumericLiteral(
  value: string,
): value is Intl.StringNumericLiteral {
  return DECIMAL_LITERAL_PATTERN.test(value)
}

export function formatEgp(piastres: number, locale: Locale): string {
  if (!Number.isSafeInteger(piastres)) {
    throw new RangeError("Piastres must be a safe integer")
  }

  const sign = piastres < 0 ? "-" : ""
  const digits = String(Math.abs(piastres)).padStart(3, "0")
  const decimal = `${sign}${digits.slice(0, -2)}.${digits.slice(-2)}`
  if (!isStringNumericLiteral(decimal)) {
    throw new RangeError("Invalid decimal representation")
  }

  return new Intl.NumberFormat(locale, {
    style: "currency",
    currency: "EGP",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(decimal)
}

function parseInstant(instant: string | Date): Date {
  const date = instant instanceof Date ? instant : new Date(instant)
  if (Number.isNaN(date.getTime())) {
    throw new RangeError("Invalid instant")
  }
  return date
}

function formatCairo(
  instant: string | Date,
  locale: Locale,
  options: Intl.DateTimeFormatOptions,
): string {
  return new Intl.DateTimeFormat(locale, {
    ...options,
    timeZone: CAIRO_TIME_ZONE,
    calendar: "gregory",
  }).format(parseInstant(instant))
}

export function formatCairoTime(
  instant: string | Date,
  locale: Locale,
): string {
  return formatCairo(instant, locale, {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  })
}

// Patients read the clock as 2:30 م, not 14:30.
export function formatCairoTime12(
  instant: string | Date,
  locale: Locale,
): string {
  return formatCairo(instant, locale, {
    hour: "numeric",
    minute: "2-digit",
    hourCycle: "h12",
  })
}

export function formatCairoDate(
  instant: string | Date,
  locale: Locale,
): string {
  return formatCairo(instant, locale, {
    year: "numeric",
    month: "short",
    day: "numeric",
  })
}

export function formatCairoDateTime(
  instant: string | Date,
  locale: Locale,
): string {
  return formatCairo(instant, locale, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  })
}

export function formatCalendarDate(date: string, locale: Locale): string {
  if (!dateSchema.safeParse(date).success) {
    throw new RangeError("Invalid calendar date")
  }
  const match = CALENDAR_DATE_PATTERN.exec(date)
  if (match === null) {
    throw new RangeError("Invalid calendar date")
  }

  const utcDate = new Date(0)
  utcDate.setUTCFullYear(
    Number(match[1]),
    Number(match[2]) - 1,
    Number(match[3]),
  )
  utcDate.setUTCHours(0, 0, 0, 0)

  return new Intl.DateTimeFormat(locale, {
    timeZone: "UTC",
    calendar: "gregory",
    year: "numeric",
    month: "long",
    day: "numeric",
  }).format(utcDate)
}

// The same, for the patient's own booking pages.
export function formatCairoDateTime12(
  instant: string | Date,
  locale: Locale,
): string {
  return formatCairo(instant, locale, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hourCycle: "h12",
  })
}
