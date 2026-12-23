import { createHmac } from "node:crypto"
import type { Database } from "@clinic-os/db/db"
import type { PublicClinicSlug } from "@clinic-os/shared/booking"
import { AppError } from "../../lib/http.ts"
import { resolveClientAddress } from "../auth/sign-in-limit.ts"
import { consumeQuota, pruneExpiredQuotas } from "../auth/sign-in-limit-repo.ts"

const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS

export const PUBLIC_READ_LIMIT = 60
export const PUBLIC_READ_WINDOW_MS = MINUTE_MS
export const CHALLENGE_CLIENT_LIMIT = 10
export const CHALLENGE_WINDOW_MS = 10 * MINUTE_MS
export const CHALLENGE_PAIR_LIMIT = 3
export const CHALLENGE_COOLDOWN_MS = MINUTE_MS
export const CHALLENGE_GLOBAL_PHONE_LIMIT = 5
export const CHALLENGE_GLOBAL_PHONE_WINDOW_MS = HOUR_MS
export const CHALLENGE_CLINIC_PHONE_LIMIT = 3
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

type LimitDomain =
  | "public-read"
  | "challenge-client"
  | "challenge-pair"
  | "challenge-cooldown"
  | "challenge-phone"
  | "challenge-clinic-phone"
  | "challenge-clinic-phone-cooldown"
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

export async function enforcePublicLimit(
  database: Database,
  input: PublicLimitInput,
): Promise<void> {
  const nowIso = new Date(input.nowMs).toISOString()
  const allowed = await database.transaction(async (tx) => {
    await tx.setRole("clinic_auth")
    await pruneExpiredQuotas(tx, nowIso)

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
      const clientPair = `${input.client}\0${input.slug}\0${input.phoneE164}`
      const clinicPhone = `${input.slug}\0${input.phoneE164}`
      const clientPairAllowed = await consume(
        "otp-verify-client-pair",
        clientPair,
        OTP_VERIFY_CLIENT_PAIR_LIMIT,
        OTP_VERIFY_WINDOW_MS,
      )
      const clinicPhoneAllowed = await consume(
        "otp-verify-clinic-phone",
        clinicPhone,
        OTP_VERIFY_CLINIC_PHONE_LIMIT,
        OTP_VERIFY_WINDOW_MS,
      )
      return clientPairAllowed && clinicPhoneAllowed
    }

    const pair = `${input.client}\0${input.slug}\0${input.phoneE164}`
    const clinicPhone = `${input.slug}\0${input.phoneE164}`
    const clientAllowed = await consume(
      "challenge-client",
      input.client,
      CHALLENGE_CLIENT_LIMIT,
      CHALLENGE_WINDOW_MS,
    )
    if (!clientAllowed) return false
    const cooldownAllowed = await consume(
      "challenge-cooldown",
      pair,
      1,
      CHALLENGE_COOLDOWN_MS,
    )
    if (!cooldownAllowed) return false
    const clinicPhoneCooldownAllowed = await consume(
      "challenge-clinic-phone-cooldown",
      clinicPhone,
      1,
      CHALLENGE_COOLDOWN_MS,
    )
    if (!clinicPhoneCooldownAllowed) return false
    const pairAllowed = await consume(
      "challenge-pair",
      pair,
      CHALLENGE_PAIR_LIMIT,
      CHALLENGE_WINDOW_MS,
    )
    if (!pairAllowed) return false
    const clinicPhoneAllowed = await consume(
      "challenge-clinic-phone",
      clinicPhone,
      CHALLENGE_CLINIC_PHONE_LIMIT,
      CHALLENGE_WINDOW_MS,
    )
    if (!clinicPhoneAllowed) return false
    return consume(
      "challenge-phone",
      input.phoneE164,
      CHALLENGE_GLOBAL_PHONE_LIMIT,
      CHALLENGE_GLOBAL_PHONE_WINDOW_MS,
    )
  })

  if (!allowed) throw new AppError("RATE_LIMITED")
}
