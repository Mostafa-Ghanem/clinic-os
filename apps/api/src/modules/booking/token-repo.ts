import { bookingManageTokens } from "@clinic-os/db/schema/booking-manage-tokens"
import { and, eq, gt, isNull } from "drizzle-orm"
import type { PublishedClinicContext } from "./scope.ts"

export async function insertManageToken(
  scope: PublishedClinicContext,
  input: {
    id: string
    appointmentId: string
    digest: Buffer
    now: string
    expiresAt: string
  },
): Promise<void> {
  await scope.orm.insert(bookingManageTokens).values({
    id: input.id,
    clinicId: scope.clinicId,
    appointmentId: input.appointmentId,
    tokenDigest: input.digest,
    createdAt: input.now,
    updatedAt: input.now,
    expiresAt: input.expiresAt,
  })
}

export async function findManageToken(
  scope: PublishedClinicContext,
  digest: Buffer,
  now: string,
) {
  const [row] = await scope.orm
    .select()
    .from(bookingManageTokens)
    .where(
      and(
        eq(bookingManageTokens.clinicId, scope.clinicId),
        eq(bookingManageTokens.tokenDigest, digest),
        gt(bookingManageTokens.expiresAt, now),
        isNull(bookingManageTokens.usedAt),
        isNull(bookingManageTokens.deletedAt),
      ),
    )
    .limit(1)
  return row
}

export async function lockManageToken(
  scope: PublishedClinicContext,
  id: string,
  now: string,
) {
  const [row] = await scope.orm
    .select()
    .from(bookingManageTokens)
    .where(
      and(
        eq(bookingManageTokens.clinicId, scope.clinicId),
        eq(bookingManageTokens.id, id),
        gt(bookingManageTokens.expiresAt, now),
        isNull(bookingManageTokens.usedAt),
        isNull(bookingManageTokens.deletedAt),
      ),
    )
    .limit(1)
    .for("update")
  return row
}

export async function consumeManageToken(
  scope: PublishedClinicContext,
  id: string,
  now: string,
): Promise<void> {
  const rows = await scope.orm
    .update(bookingManageTokens)
    .set({ usedAt: now, updatedAt: now })
    .where(
      and(
        eq(bookingManageTokens.clinicId, scope.clinicId),
        eq(bookingManageTokens.id, id),
        isNull(bookingManageTokens.usedAt),
      ),
    )
    .returning({ id: bookingManageTokens.id })
  if (rows.length !== 1)
    throw new Error("Management token changed during action")
}
