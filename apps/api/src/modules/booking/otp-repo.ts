import { outboundMessages } from "@clinic-os/db/schema/outbound-messages"
import { and, eq, isNull } from "drizzle-orm"
import type { PublishedClinicContext } from "./scope.ts"

export async function recordPendingOtp(
  scope: PublishedClinicContext,
  input: {
    id: string
    challengeId: string
    generation: number
    phoneE164: string
    now: string
  },
): Promise<void> {
  await scope.orm.insert(outboundMessages).values({
    id: input.id,
    clinicId: scope.clinicId,
    phoneChallengeId: input.challengeId,
    kind: "phone_otp",
    channel: "sms",
    toE164: input.phoneE164,
    idempotencyKey: `otp:${input.challengeId}:${input.generation}`,
    scheduledAt: input.now,
    createdAt: input.now,
    updatedAt: input.now,
  })
}

export async function recordOtpOutcome(
  scope: PublishedClinicContext,
  id: string,
  outcome: "sent" | "failed",
  now: string,
): Promise<void> {
  await scope.orm
    .update(outboundMessages)
    .set({
      status: outcome,
      updatedAt: now,
      ...(outcome === "sent"
        ? { sentAt: now }
        : { failedAt: now, failureCode: "sms_failed" }),
    })
    .where(
      and(
        eq(outboundMessages.clinicId, scope.clinicId),
        eq(outboundMessages.id, id),
        eq(outboundMessages.status, "pending"),
        isNull(outboundMessages.deletedAt),
      ),
    )
}
