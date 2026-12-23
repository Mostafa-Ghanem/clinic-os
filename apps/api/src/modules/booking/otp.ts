import { randomUUID } from "node:crypto"
import type { Database } from "@clinic-os/db/db"
import type { BookingChallengeResponse } from "@clinic-os/shared/booking"
import {
  type ChallengeIssuer,
  createFakeChallengeHandle,
  issueChallenge,
} from "./challenge-service.ts"
import {
  type OtpOutcome,
  recordOtpOutcome,
  recordPendingOtp,
} from "./otp-repo.ts"
import { withPublished } from "./scope.ts"

export interface SmsPort {
  // Set only by fakes that reach no phone. Anything else counts as live.
  readonly synthetic?: true
  // The provider's own ID for the text. A STOP reply names the text by it.
  send(input: {
    phoneE164: string
    code: string
  }): Promise<{ readonly providerMessageId: string }>
}

export interface BotCheckPort {
  verify(input: {
    token?: string
    client: string
    slug: string
  }): Promise<boolean>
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
  const result = await withPublished(database, slug, async (scope) => {
    const issued = await issueChallenge(scope, phoneE164, now, issuer)
    if (!issued) {
      return {
        kind: "suppressed" as const,
        challengeHandle: createFakeChallengeHandle(
          issuer.secret,
          scope.clinicId,
          phoneE164,
          now,
        ),
      }
    }
    const id = newId()
    await recordPendingOtp(scope, {
      id,
      challengeId: issued.challengeId,
      generation: issued.generation,
      phoneE164,
      now,
    })
    return { kind: "issued" as const, id, issued }
  })
  if (result.kind === "suppressed") {
    return {
      challengeHandle: result.challengeHandle,
      expiresAt: new Date(Date.parse(now) + 300_000).toISOString(),
    }
  }
  let outcome: OtpOutcome
  try {
    const { providerMessageId } = await sms.send({
      phoneE164,
      code: result.issued.code,
    })
    outcome = { status: "sent", providerMessageId }
  } catch {
    outcome = { status: "failed" }
  }
  await withPublished(database, slug, (scope) =>
    recordOtpOutcome(scope, result.id, outcome, now),
  )
  return {
    challengeHandle: result.issued.challengeHandle,
    expiresAt: result.issued.expiresAt,
  }
}
