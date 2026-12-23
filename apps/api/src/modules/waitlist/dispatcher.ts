import type { Id, Instant } from "@clinic-os/shared/base"
import { cairoAppointmentTime } from "@clinic-os/shared/reminders"
import { renderWaitlistOffer } from "@clinic-os/shared/waitlist"
import { v7 as uuidv7 } from "uuid"
import type { PublishedClinicContext } from "../booking/scope.ts"
import type { MessageChannels, SendResult } from "../messaging/channels.ts"
import { toInstant } from "../patient-links/audit-repo.ts"
import { expireOffers, releaseOffer } from "./offers.ts"
import { claimUnsentOffers, recordSend } from "./repo.ts"
import { waitlistToken } from "./token.ts"

const LEASE_MS = 60_000
const RETRY_MS = 60_000
const MAX_ATTEMPTS = 3
const CEILING_RETRY_MS = 10 * 60_000

export interface WaitlistDispatcherDeps {
  readonly runInClinic: <T>(
    clinicId: Id,
    fn: (scope: PublishedClinicContext) => Promise<T>,
  ) => Promise<T>
  readonly channels: MessageChannels
  readonly secret: string
  // Spends one text from the clinic and system ceilings; false when full.
  readonly reserveText: (clinicSlug: string) => Promise<boolean>
  readonly publicOrigin: string
  readonly now: () => Instant
  readonly newId?: () => Id
}

export function createWaitlistDispatcher(deps: WaitlistDispatcherDeps) {
  const newId = deps.newId ?? uuidv7

  // Expires old offers, then sends new ones. Provider calls stay outside
  // database transactions and reuse one key per offer.
  return async function tick(clinicId: Id): Promise<{ sent: number }> {
    const now = deps.now()
    await deps.runInClinic(clinicId, (scope) => expireOffers(scope, now, newId))
    const claimed = await deps.runInClinic(clinicId, (scope) =>
      claimUnsentOffers(
        scope,
        now,
        new Date(Date.parse(now) + LEASE_MS).toISOString(),
      ),
    )
    let sent = 0
    for (const offer of claimed) {
      if (offer.phoneE164 === null) continue
      const display = cairoAppointmentTime(toInstant(offer.startsAt))
      const token = waitlistToken(deps.secret, clinicId, offer.id)
      const request = {
        idempotencyKey: `waitlist:${offer.id}`,
        destination: offer.phoneE164,
        text: renderWaitlistOffer({
          clinicName: offer.clinicName,
          cairoDate: display.cairoDate,
          cairoTime: display.cairoTime,
          // The fragment keeps the secret out of server access logs.
          link: `${deps.publicOrigin}/waitlist#${token}`,
        }),
      }
      const sendText = async (): Promise<SendResult | undefined> =>
        (await deps.reserveText(offer.clinicSlug))
          ? deps.channels.sms.send(request)
          : undefined
      let result: SendResult | undefined =
        offer.channel === "sms"
          ? await sendText()
          : await deps.channels.chat.send(request)
      if (
        result?.kind === "permanent" &&
        offer.channel === "chat" &&
        offer.smsFallback
      ) {
        result = await sendText()
      }
      // A full ceiling is not a failed send: wait, and let the offer expire.
      if (result === undefined) {
        const held = deps.now()
        await deps.runInClinic(clinicId, (scope) =>
          recordSend(
            scope,
            offer.id,
            {
              sendStatus: "pending",
              sendAttempts: offer.attempts,
              nextSendAt: new Date(
                Date.parse(held) + CEILING_RETRY_MS,
              ).toISOString(),
            },
            held,
          ),
        )
        continue
      }
      const attempts = offer.attempts + 1
      const at = deps.now()
      const next = new Date(Date.parse(at) + RETRY_MS).toISOString()
      await deps.runInClinic(clinicId, async (scope) => {
        const failed =
          result.kind === "permanent" ||
          (result.kind === "retryable" && attempts >= MAX_ATTEMPTS)
        await recordSend(
          scope,
          offer.id,
          {
            sendStatus:
              result.kind === "accepted"
                ? "sent"
                : failed
                  ? "failed"
                  : "pending",
            sendAttempts: attempts,
            nextSendAt: next,
            ...(result.kind === "accepted"
              ? { providerMsgId: result.providerMessageId }
              : {}),
          },
          at,
        )
        // Nobody can answer a message that never left: move to the next person.
        if (failed) {
          await releaseOffer(scope, offer.id, "withdrawn", at, newId)
        }
      })
      if (result.kind === "accepted") sent += 1
    }
    return { sent }
  }
}
