import { createHmac, timingSafeEqual } from "node:crypto"
import { bookingChallengeRequestSchema } from "@clinic-os/shared/booking"
import {
  createChallenge,
  lockChallenge,
  updateChallenge,
} from "./challenge-repo.ts"
import type { PublishedClinicContext } from "./scope.ts"

const invalid = { ok: false } as const
export type ChallengeVerification = { readonly ok: true } | typeof invalid

export interface ChallengeIssuer {
  readonly secret: Buffer
  readonly newId: () => string
  readonly newCode: () => string
}

export interface IssuedChallenge {
  readonly challengeId: string
  readonly generation: number
  readonly expiresAt: string
  readonly code: string
}

function digest(
  secret: Buffer,
  clinicId: string,
  id: string,
  phone: string,
  generation: number,
  code: string,
) {
  return createHmac("sha256", secret)
    .update(`${clinicId}:${id}:${phone}:${generation}:${code}`)
    .digest()
}

export async function issueChallenge(
  scope: PublishedClinicContext,
  phoneInput: string,
  now: string,
  issuer: ChallengeIssuer,
): Promise<IssuedChallenge | undefined> {
  const { phoneE164 } = bookingChallengeRequestSchema.parse({
    phoneE164: phoneInput,
  })
  const code = issuer.newCode()
  if (!/^[0-9]{6}$/.test(code))
    throw new Error("Invalid challenge code generator")
  const proposedId = issuer.newId()
  const expiresAt = new Date(Date.parse(now) + 5 * 60_000).toISOString()
  const created = await createChallenge(scope, {
    id: proposedId,
    phoneE164,
    now,
    expiresAt,
    digest: digest(
      issuer.secret,
      scope.clinicId,
      proposedId,
      phoneE164,
      1,
      code,
    ),
  })
  const row = await lockChallenge(scope, phoneE164)
  if (row === undefined)
    throw new Error("Missing challenge after singleton insert")
  let generation = 1
  if (!created) {
    if (
      row.lockedUntil !== null &&
      Date.parse(row.lockedUntil) > Date.parse(now)
    )
      return undefined
    if (Date.parse(row.updatedAt) + 60_000 > Date.parse(now)) return undefined
    generation = row.generation + 1
    await updateChallenge(scope, row.id, {
      secretDigest: digest(
        issuer.secret,
        scope.clinicId,
        row.id,
        phoneE164,
        generation,
        code,
      ),
      generation,
      attempts: row.attempts === 5 ? 0 : row.attempts,
      lockedUntil: null,
      verifiedAt: null,
      consumedAt: null,
      updatedAt: now,
      expiresAt,
    })
  }
  return { challengeId: row.id, generation, expiresAt, code }
}

export async function verifyAndConsume(
  scope: PublishedClinicContext,
  input: { phoneE164: string; generation: number; code: string },
  now: string,
  secret: Buffer,
): Promise<ChallengeVerification> {
  const row = await lockChallenge(scope, input.phoneE164)
  if (
    row === undefined ||
    row.generation !== input.generation ||
    row.consumedAt !== null ||
    row.verifiedAt !== null ||
    Date.parse(row.expiresAt) <= Date.parse(now) ||
    row.attempts >= 5 ||
    (row.lockedUntil !== null && Date.parse(row.lockedUntil) > Date.parse(now))
  )
    return invalid
  if (!/^[0-9]{6}$/.test(input.code)) return invalid
  const actual = digest(
    secret,
    scope.clinicId,
    row.id,
    row.phoneE164,
    row.generation,
    input.code,
  )
  if (!timingSafeEqual(actual, row.secretDigest)) {
    const attempts = row.attempts + 1
    await updateChallenge(scope, row.id, {
      attempts,
      updatedAt: now,
      lockedUntil:
        attempts === 5
          ? new Date(Date.parse(now) + 60 * 60_000).toISOString()
          : null,
    })
    return invalid
  }
  await updateChallenge(scope, row.id, {
    verifiedAt: now,
    consumedAt: now,
    updatedAt: now,
  })
  return { ok: true }
}
