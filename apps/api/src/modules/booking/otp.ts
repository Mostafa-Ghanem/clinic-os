import { randomUUID } from "node:crypto"
import type { Database } from "@clinic-os/db/db"
import type { BookingChallengeResponse } from "@clinic-os/shared/booking"
import { type ChallengeIssuer, issueChallenge } from "./challenge-service.ts"
import { recordOtpOutcome, recordPendingOtp } from "./otp-repo.ts"
import { withPublished } from "./scope.ts"

export interface SmsPort {
  send(input: { phoneE164: string; code: string }): Promise<void>
}

export async function deliverOtp(
  database: Database,
  slug: string,
  phoneE164: string,
  now: string,
  issuer: ChallengeIssuer,
  sms: SmsPort,
  newId: () => string = randomUUID,
): Promise<BookingChallengeResponse> {
  const pending = await withPublished(database, slug, async (scope) => {
    const issued = await issueChallenge(scope, phoneE164, now, issuer)
    if (!issued) return undefined
    const id = newId()
    await recordPendingOtp(scope, {
      id,
      challengeId: issued.challengeId,
      generation: issued.generation,
      phoneE164,
      now,
    })
    return { id, issued }
  })
  if (!pending)
    return {
      generation: 1,
      expiresAt: new Date(Date.parse(now) + 300_000).toISOString(),
    }
  let outcome: "sent" | "failed" = "sent"
  try {
    await sms.send({ phoneE164, code: pending.issued.code })
  } catch {
    outcome = "failed"
  }
  await withPublished(database, slug, (scope) =>
    recordOtpOutcome(scope, pending.id, outcome, now),
  )
  return {
    generation: pending.issued.generation,
    expiresAt: pending.issued.expiresAt,
  }
}
