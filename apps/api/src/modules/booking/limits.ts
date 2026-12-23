import { createHmac } from "node:crypto"
import type { Database, Transaction } from "@clinic-os/db/db"
import type { PublicClinicSlug } from "@clinic-os/shared/booking"
import { AppError } from "../../lib/http.ts"
import { resolveClientAddress } from "../auth/sign-in-limit.ts"
import { consumeQuota, pruneExpiredQuotas } from "../auth/sign-in-limit-repo.ts"

const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS
const DAY_MS = 24 * HOUR_MS

export const PUBLIC_READ_LIMIT = 60
export const PUBLIC_READ_WINDOW_MS = MINUTE_MS
export const CHALLENGE_CLIENT_LIMIT = 10
export const CHALLENGE_WINDOW_MS = 10 * MINUTE_MS
export const CHALLENGE_PAIR_LIMIT = 3
export const CHALLENGE_COOLDOWN_MS = MINUTE_MS
export const CHALLENGE_GLOBAL_PHONE_LIMIT = 5
export const CHALLENGE_GLOBAL_PHONE_WINDOW_MS = HOUR_MS
export const CHALLENGE_CLINIC_PHONE_LIMIT = 3
// Total cost ceilings for booking codes, whoever asks and from wherever.
export const SMS_CLINIC_HOUR_LIMIT = 60
export const SMS_CLINIC_DAY_LIMIT = 200
export const SMS_SYSTEM_HOUR_LIMIT = 300
export const SMS_SYSTEM_DAY_LIMIT = 1000
export const OTP_VERIFY_CLIENT_PAIR_LIMIT = 5
export const OTP_VERIFY_CLINIC_PHONE_LIMIT = 15
export const OTP_VERIFY_WINDOW_MS = HOUR_MS
export const BOOKING_MANAGEMENT_LIMIT = 20
export const BOOKING_MANAGEMENT_WINDOW_MS = 10 * MINUTE_MS
export const PATIENT_LINK_LIMIT = 30
export const PATIENT_LINK_WINDOW_MS = 10 * MINUTE_MS

interface PublicLimitBase {
  readonly secret: string
  readonly client: string
  readonly nowMs: number
}

export type PublicLimitInput =
  | (PublicLimitBase & { readonly operation: "read" })
  | (PublicLimitBase & { readonly operation: "booking-management" })
  | (PublicLimitBase & { readonly operation: "patient-link" })
  | (PublicLimitBase & { readonly operation: "challenge-client" })
  | (PublicLimitBase & {
      readonly operation: "challenge"
      readonly slug: PublicClinicSlug
      readonly phoneE164: string
    })
  | (PublicLimitBase & {
      readonly operation: "otp-verify"
      readonly slug: PublicClinicSlug
      readonly phoneE164: string
    })
  | (Omit<PublicLimitBase, "client"> & {
      readonly operation: "otp-verify-phone"
      readonly slug: PublicClinicSlug
      readonly phoneE164: string
    })

type LimitDomain =
  | "public-read"
  | "challenge-client"
  | "challenge-pair"
  | "challenge-cooldown"
  | "challenge-phone"
  | "challenge-clinic-phone"
  | "challenge-clinic-phone-cooldown"
  | "sms-clinic-hour"
  | "sms-clinic-day"
  | "sms-system-hour"
  | "sms-system-day"
  | "otp-verify-client-pair"
  | "otp-verify-clinic-phone"
  | "booking-management"
  | "patient-link"

function limitDigest(
  secret: string,
  domain: LimitDomain,
  value: string,
): Buffer {
  const key = createHmac("sha256", secret)
    .update("clinic-os/booking-limit/v1")
    .digest()
  return createHmac("sha256", key)
    .update(`${domain}\0${value}`, "utf8")
    .digest()
}

export const resolveBookingClientAddress = resolveClientAddress

type LimitRule = readonly [LimitDomain, string, number, number]

// Shared by every text that costs money. One fixed order avoids deadlocks.
function smsCeilingRules(slug: string): readonly LimitRule[] {
  return [
    ["sms-clinic-hour", slug, SMS_CLINIC_HOUR_LIMIT, HOUR_MS],
    ["sms-clinic-day", slug, SMS_CLINIC_DAY_LIMIT, DAY_MS],
    ["sms-system-hour", "all", SMS_SYSTEM_HOUR_LIMIT, HOUR_MS],
    ["sms-system-day", "all", SMS_SYSTEM_DAY_LIMIT, DAY_MS],
  ]
}

// Thrown inside a transaction, so every quota it already counted is undone.
class QuotaRefused extends Error {}

// For texts the system sends on its own. It counts in the same rows as booking
// codes, and a refusal rolls back so that retries spend nothing.
export async function consumeSmsCeiling(
  database: Database,
  input: {
    readonly secret: string
    readonly slug: string
    readonly nowMs: number
  },
): Promise<boolean> {
  const nowIso = new Date(input.nowMs).toISOString()
  try {
    await database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      for (const [domain, value, limit, windowMs] of smsCeilingRules(
        input.slug,
      )) {
        const allowed = await consumeQuota(
          tx,
          {
            scope: "client",
            digest: limitDigest(input.secret, domain, value),
            limit,
            windowMs,
          },
          nowIso,
          new Date(input.nowMs + windowMs).toISOString(),
        )
        if (!allowed) throw new QuotaRefused()
      }
    })
  } catch (error) {
    if (error instanceof QuotaRefused) return false
    throw error
  }
  return true
}

// Quotas shared by everyone who names a phone ("challenge" and
// "otp-verify-phone") may only be spent once the caller has shown a published
// clinic, and for verification also a live challenge handle. Otherwise a
// stranger could spend them and lock the phone's owner out.
export async function enforcePublicLimit(
  database: Database,
  input: PublicLimitInput,
): Promise<void> {
  const nowIso = new Date(input.nowMs).toISOString()
  const consumeAll = async (tx: Transaction): Promise<boolean> => {
    async function consume(
      domain: LimitDomain,
      value: string,
      limit: number,
      windowMs: number,
    ): Promise<boolean> {
      return consumeQuota(
        tx,
        {
          scope: "client",
          digest: limitDigest(input.secret, domain, value),
          limit,
          windowMs,
        },
        nowIso,
        new Date(input.nowMs + windowMs).toISOString(),
      )
    }

    if (input.operation === "read") {
      return consume(
        "public-read",
        input.client,
        PUBLIC_READ_LIMIT,
        PUBLIC_READ_WINDOW_MS,
      )
    }

    if (input.operation === "booking-management") {
      return consume(
        "booking-management",
        input.client,
        BOOKING_MANAGEMENT_LIMIT,
        BOOKING_MANAGEMENT_WINDOW_MS,
      )
    }

    if (input.operation === "patient-link") {
      return consume(
        "patient-link",
        input.client,
        PATIENT_LINK_LIMIT,
        PATIENT_LINK_WINDOW_MS,
      )
    }

    if (input.operation === "otp-verify") {
      return consume(
        "otp-verify-client-pair",
        `${input.client}\0${input.slug}\0${input.phoneE164}`,
        OTP_VERIFY_CLIENT_PAIR_LIMIT,
        OTP_VERIFY_WINDOW_MS,
      )
    }

    if (input.operation === "otp-verify-phone") {
      return consume(
        "otp-verify-clinic-phone",
        `${input.slug}\0${input.phoneE164}`,
        OTP_VERIFY_CLINIC_PHONE_LIMIT,
        OTP_VERIFY_WINDOW_MS,
      )
    }

    if (input.operation === "challenge-client") {
      return consume(
        "challenge-client",
        input.client,
        CHALLENGE_CLIENT_LIMIT,
        CHALLENGE_WINDOW_MS,
      )
    }

    const pair = `${input.client}\0${input.slug}\0${input.phoneE164}`
    const clinicPhone = `${input.slug}\0${input.phoneE164}`
    // All or nothing: one refusal undoes the quotas counted before it, so a
    // request that sends no text costs nobody anything. The rows stay locked
    // until the transaction ends, which keeps every limit exact, and one fixed
    // order keeps concurrent requests free of deadlocks.
    const rules: readonly LimitRule[] = [
      ["challenge-cooldown", pair, 1, CHALLENGE_COOLDOWN_MS],
      [
        "challenge-clinic-phone-cooldown",
        clinicPhone,
        1,
        CHALLENGE_COOLDOWN_MS,
      ],
      ["challenge-pair", pair, CHALLENGE_PAIR_LIMIT, CHALLENGE_WINDOW_MS],
      [
        "challenge-clinic-phone",
        clinicPhone,
        CHALLENGE_CLINIC_PHONE_LIMIT,
        CHALLENGE_WINDOW_MS,
      ],
      [
        "challenge-phone",
        input.phoneE164,
        CHALLENGE_GLOBAL_PHONE_LIMIT,
        CHALLENGE_GLOBAL_PHONE_WINDOW_MS,
      ],
      ...smsCeilingRules(input.slug),
    ]
    for (const [domain, value, limit, windowMs] of rules) {
      if (!(await consume(domain, value, limit, windowMs)))
        throw new QuotaRefused()
    }
    return true
  }

  const allowed = await database
    .transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      const result = await consumeAll(tx)
      // Cleanup runs last and skips locked rows, so it never waits.
      await pruneExpiredQuotas(tx, nowIso)
      return result
    })
    .catch((error: unknown) => {
      if (error instanceof QuotaRefused) return false
      throw error
    })

  if (!allowed) throw new AppError("RATE_LIMITED")
}
