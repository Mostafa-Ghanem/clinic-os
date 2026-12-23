import { bookingPhoneChallenges } from "@clinic-os/db/schema/booking-phone-challenges"
import { and, eq } from "drizzle-orm"
import type { PublishedClinicContext } from "./scope.ts"

export async function lockChallenge(
  scope: PublishedClinicContext,
  phoneE164: string,
) {
  const [row] = await scope.orm
    .select()
    .from(bookingPhoneChallenges)
    .where(
      and(
        eq(bookingPhoneChallenges.clinicId, scope.clinicId),
        eq(bookingPhoneChallenges.phoneE164, phoneE164),
      ),
    )
    .limit(1)
    .for("update")
  return row
}

export async function readChallenge(
  scope: PublishedClinicContext,
  phoneE164: string,
) {
  const [row] = await scope.orm
    .select()
    .from(bookingPhoneChallenges)
    .where(
      and(
        eq(bookingPhoneChallenges.clinicId, scope.clinicId),
        eq(bookingPhoneChallenges.phoneE164, phoneE164),
      ),
    )
    .limit(1)
  return row
}

export async function createChallenge(
  scope: PublishedClinicContext,
  input: {
    id: string
    phoneE164: string
    digest: Buffer
    now: string
    expiresAt: string
  },
): Promise<boolean> {
  const rows = await scope.orm
    .insert(bookingPhoneChallenges)
    .values({
      id: input.id,
      clinicId: scope.clinicId,
      phoneE164: input.phoneE164,
      secretDigest: input.digest,
      createdAt: input.now,
      updatedAt: input.now,
      expiresAt: input.expiresAt,
    })
    .onConflictDoNothing({
      target: [
        bookingPhoneChallenges.clinicId,
        bookingPhoneChallenges.phoneE164,
      ],
    })
    .returning({ id: bookingPhoneChallenges.id })
  return rows.length === 1
}

export async function updateChallenge(
  scope: PublishedClinicContext,
  id: string,
  patch: Partial<
    Pick<
      typeof bookingPhoneChallenges.$inferInsert,
      | "secretDigest"
      | "generation"
      | "attempts"
      | "lockedUntil"
      | "verifiedAt"
      | "consumedAt"
      | "updatedAt"
      | "expiresAt"
    >
  >,
): Promise<void> {
  await scope.orm
    .update(bookingPhoneChallenges)
    .set(patch)
    .where(
      and(
        eq(bookingPhoneChallenges.clinicId, scope.clinicId),
        eq(bookingPhoneChallenges.id, id),
      ),
    )
}
