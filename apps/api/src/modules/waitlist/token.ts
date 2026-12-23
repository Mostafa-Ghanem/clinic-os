import { createHmac, timingSafeEqual } from "node:crypto"
import type { Id } from "@clinic-os/shared/base"

// Derived rather than stored: the sender can rebuild the same link on a retry,
// and no usable secret sits in the database.
export function waitlistToken(
  secret: string,
  clinicId: Id,
  offerId: Id,
): string {
  const mac = createHmac("sha256", secret)
    .update(`clinic-os/waitlist-offer/v1\0${clinicId}\0${offerId}`)
    .digest("base64url")
  return `${clinicId}.${offerId}.${mac}`
}

export function readWaitlistToken(
  secret: string,
  token: string,
): { clinicId: Id; offerId: Id } | undefined {
  const [clinicId = "", offerId = ""] = token.split(".")
  const expected = Buffer.from(waitlistToken(secret, clinicId, offerId))
  const actual = Buffer.from(token)
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    return undefined
  }
  return { clinicId, offerId }
}
