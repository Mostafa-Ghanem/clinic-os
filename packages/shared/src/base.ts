import { z } from "zod"

const UUID_V7_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const UUID_V4_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const MOBILE_PATTERN = /^\+20(?:10|11|12|15)[0-9]{8}$/
const DATE_PATTERN = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/
const INSTANT_PATTERN =
  /^([0-9]{4}-[0-9]{2}-[0-9]{2})T([0-9]{2}):([0-9]{2}):([0-9]{2})\.[0-9]{3}Z$/
const DIGITS_PATTERN = /^(?:0|[1-9][0-9]*)$/
const MESSAGE_KEY_PATTERN = /^errors\.[a-z][A-Za-z]*$/

export const MAX_MONEY_PIASTRES = 2147483647

export const ERROR_CODES = [
  "VALIDATION_ERROR",
  "UNAUTHENTICATED",
  "FORBIDDEN",
  "NOT_FOUND",
  "CONFLICT",
  "INVITE_UNAVAILABLE",
  "RATE_LIMITED",
  "INTERNAL_ERROR",
] as const

export type ErrorCode = (typeof ERROR_CODES)[number]

export const ERROR_MESSAGE_KEYS: Readonly<Record<ErrorCode, string>> =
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

export function findErrorMessageKeyIssues(
  messageKeys: Readonly<Record<string, string>>,
  codes: readonly string[],
): string[] {
  const issues: string[] = []
  const seenKeys = new Set<string>()
  for (const code of codes) {
    const messageKey = messageKeys[code] ?? ""
    if (!MESSAGE_KEY_PATTERN.test(messageKey)) {
      issues.push(`${code}: malformed messageKey`)
    } else if (seenKeys.has(messageKey)) {
      issues.push(`${code}: duplicate messageKey`)
    }
    seenKeys.add(messageKey)
  }
  for (const code of Object.keys(messageKeys)) {
    if (!codes.includes(code)) {
      issues.push(`${code}: unexpected code`)
    }
  }
  return issues
}

const errorMessageKeyIssues = findErrorMessageKeyIssues(
  ERROR_MESSAGE_KEYS,
  ERROR_CODES,
)
if (errorMessageKeyIssues.length > 0) {
  throw new Error(
    `Inconsistent error message keys: ${errorMessageKeyIssues.join("; ")}`,
  )
}

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
}

function daysInMonth(year: number, month: number): number {
  if (month === 2) {
    return isLeapYear(year) ? 29 : 28
  }
  return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31
}

function isDateString(value: string): boolean {
  const match = DATE_PATTERN.exec(value)
  if (match === null) {
    return false
  }
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  return (
    year >= 1 &&
    month >= 1 &&
    month <= 12 &&
    day >= 1 &&
    day <= daysInMonth(year, month)
  )
}

function isInstantString(value: string): boolean {
  const match = INSTANT_PATTERN.exec(value)
  if (match === null || !isDateString(match[1] ?? "")) {
    return false
  }
  return (
    Number(match[2]) <= 23 && Number(match[3]) <= 59 && Number(match[4]) <= 59
  )
}

function boundedInteger(min: number, max: number) {
  return z
    .string()
    .regex(DIGITS_PATTERN)
    .transform((value) => Number(value))
    .pipe(z.int().min(min).max(max))
}

export const idSchema = z.string().regex(UUID_V7_PATTERN)
export const requestIdSchema = z.string().regex(UUID_V4_PATTERN)
export const moneySchema = z.int().min(0).max(MAX_MONEY_PIASTRES)
export const mobileSchema = z.string().regex(MOBILE_PATTERN)
export const dateSchema = z.string().refine(isDateString)
export const instantSchema = z.string().refine(isInstantString)

export const pageQuerySchema = z.strictObject({
  page: boundedInteger(1, 1_000_000).default(1),
  pageSize: boundedInteger(1, 100).default(20),
})

export const errorCodeSchema = z.enum(ERROR_CODES)

export const errorDetailSchema = z.strictObject({
  path: z.string().min(1),
  code: z.string().min(1),
})

const errorBodySchema = z
  .strictObject({
    code: errorCodeSchema,
    messageKey: z.string().min(1),
    requestId: requestIdSchema,
    details: z.array(errorDetailSchema).min(1).optional(),
  })
  .refine((error) => ERROR_MESSAGE_KEYS[error.code] === error.messageKey, {
    message: "messageKey must match code",
    path: ["messageKey"],
  })

export const errorEnvelopeSchema = z.strictObject({
  error: errorBodySchema,
})

export type Id = z.infer<typeof idSchema>
export type RequestId = z.infer<typeof requestIdSchema>
export type Money = z.infer<typeof moneySchema>
export type Mobile = z.infer<typeof mobileSchema>
export type CalendarDate = z.infer<typeof dateSchema>
export type Instant = z.infer<typeof instantSchema>
export type PageQuery = z.infer<typeof pageQuerySchema>
export type ErrorDetail = z.infer<typeof errorDetailSchema>
export type ErrorEnvelope = z.infer<typeof errorEnvelopeSchema>
