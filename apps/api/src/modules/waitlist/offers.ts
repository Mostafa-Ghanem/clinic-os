import type { Id, Instant } from "@clinic-os/shared/base"
import { cairoDate, freeSlots } from "@clinic-os/shared/free-slots"
import { v7 as uuidv7 } from "uuid"
import { AppError } from "../../lib/http.ts"
import { slotInputs } from "../appointments/repo.ts"
import type { PublishedClinicContext } from "../booking/scope.ts"
import { toInstant } from "../patient-links/audit-repo.ts"
import {
  closeOffer,
  findCancelledSlot,
  findOffer,
  findPendingSlotOffer,
  insertOffer,
  listExpiredOffers,
  lockCandidates,
  lockEntry,
  lockOffer,
  type SlotKey,
  setEntryStatus,
} from "./repo.ts"

export const OFFER_LIFETIME_MS = 2 * 60 * 60_000
// An offer closes this long before the slot, and needs as long again to be read.
export const OFFER_CUTOFF_MS = 15 * 60_000

type Scope = PublishedClinicContext

async function slotFits(
  scope: Scope,
  slot: SlotKey,
  serviceId: Id,
  now: Instant,
): Promise<boolean> {
  try {
    const inputs = await slotInputs(
      scope,
      {
        date: cairoDate(slot.startsAt),
        branchId: slot.branchId,
        providerId: slot.providerId,
        serviceId,
      },
      { lockProvider: false },
    )
    return freeSlots({ ...inputs, now }).some(
      (free) => free.startsAt === slot.startsAt,
    )
  } catch (error) {
    // A retired service or provider must not make the cancellation fail.
    if (error instanceof AppError) return false
    throw error
  }
}

// Runs inside the transaction that freed the slot. It only records the offer;
// sending happens later, outside any transaction. The offer does not reserve
// the slot: booking is still decided by the appointment constraints.
export async function offerFreedSlot(
  scope: Scope,
  freed: SlotKey,
  now: Instant,
  newId: () => Id = uuidv7,
): Promise<boolean> {
  const slot = { ...freed, startsAt: toInstant(freed.startsAt) }
  const startsMs = Date.parse(slot.startsAt)
  const nowMs = Date.parse(now)
  if (startsMs - nowMs < 2 * OFFER_CUTOFF_MS) return false
  if (await findPendingSlotOffer(scope, slot)) return false
  const candidates = await lockCandidates(scope, slot, cairoDate(slot.startsAt))
  for (const entry of candidates) {
    if (!(await slotFits(scope, slot, entry.serviceId, now))) continue
    const inserted = await insertOffer(scope, {
      id: newId(),
      clinicId: scope.clinicId,
      entryId: entry.id,
      providerId: slot.providerId,
      branchId: slot.branchId,
      startsAt: slot.startsAt,
      expiresAt: new Date(
        Math.min(nowMs + OFFER_LIFETIME_MS, startsMs - OFFER_CUTOFF_MS),
      ).toISOString(),
      createdAt: now,
      updatedAt: now,
      nextSendAt: now,
    })
    if (!inserted) continue
    await setEntryStatus(scope, entry.id, "offered", now)
    return true
  }
  return false
}

export async function offerCancelledAppointment(
  scope: Scope,
  appointmentId: Id,
  now: Instant,
  newId: () => Id = uuidv7,
): Promise<boolean> {
  const slot = await findCancelledSlot(scope, appointmentId)
  return slot === undefined ? false : offerFreedSlot(scope, slot, now, newId)
}

// Ends a pending offer, puts the patient back in the queue and passes the slot
// to the next person. Callers lock the entry before the offer.
export async function releaseOffer(
  scope: Scope,
  offerId: Id,
  status: "declined" | "expired" | "unavailable" | "withdrawn",
  now: Instant,
  newId: () => Id = uuidv7,
): Promise<boolean> {
  const found = await findOffer(scope, offerId)
  if (found === undefined) return false
  const entry = await lockEntry(scope, found.entryId)
  const offer = await lockOffer(scope, offerId)
  if (offer?.status !== "pending") return false
  await closeOffer(scope, offer.id, status, now)
  if (entry?.status === "offered") {
    await setEntryStatus(scope, entry.id, "waiting", now)
  }
  if (status !== "unavailable") {
    await offerFreedSlot(scope, offer, now, newId)
  }
  return true
}

export async function expireOffers(
  scope: Scope,
  now: Instant,
  newId: () => Id = uuidv7,
): Promise<number> {
  let expired = 0
  for (const offer of await listExpiredOffers(scope, now)) {
    if (await releaseOffer(scope, offer.id, "expired", now, newId)) {
      expired += 1
    }
  }
  return expired
}
