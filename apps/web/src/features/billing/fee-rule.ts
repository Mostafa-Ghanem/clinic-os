import type { Appointment } from "@clinic-os/shared/appointments"
import type { ChargeDto, Ledger } from "@clinic-os/shared/billing"
import { cairoDate } from "@clinic-os/shared/free-slots"

// The one rule for "may this fee be recorded already?", used by the board, the
// collect dialog and the account form.

export type FeeTarget = {
  // Null for a fee that will not be linked to a visit.
  readonly appointmentId: string | null
  readonly serviceId: string
  // The Cairo day of the visit, or today without one.
  readonly day: string
}

export type FeeCheck =
  // A fee is linked to this visit.
  | { readonly state: "recorded"; readonly charges: readonly ChargeDto[] }
  // A fee with no visit link may already cover it: a person has to look.
  | { readonly state: "unlinked"; readonly charges: readonly ChargeDto[] }
  // Older fees are not on the newest page, so none cannot be claimed.
  | { readonly state: "unknown" }
  | { readonly state: "none" }

export type FeeLedger = Pick<Ledger, "charges" | "pageSize">

export function checkFee(ledger: FeeLedger, target: FeeTarget): FeeCheck {
  // A voided fee is no fee; a refunded one is still recorded.
  const kept = ledger.charges.filter((charge) => !charge.voided)
  if (target.appointmentId !== null) {
    const linked = kept.filter(
      (charge) => charge.appointmentId === target.appointmentId,
    )
    if (linked.length > 0) return { state: "recorded", charges: linked }
  }
  // Same service whatever the day, or any service on the visit's day.
  const unlinked = kept.filter(
    (charge) =>
      charge.appointmentId === null &&
      (charge.serviceId === target.serviceId ||
        cairoDate(charge.createdAt) === target.day),
  )
  if (unlinked.length > 0) return { state: "unlinked", charges: unlinked }
  return ledger.charges.length >= ledger.pageSize
    ? { state: "unknown" }
    : { state: "none" }
}

export const NO_VISIT = "none"
// Nothing chosen yet: the form cannot be sent.
const UNCHOSEN = ""

type Choice = Pick<Appointment, "id" | "serviceId" | "startsAt">

export function visitTarget(visit: Choice): FeeTarget {
  return {
    appointmentId: visit.id,
    serviceId: visit.serviceId,
    day: cairoDate(visit.startsAt),
  }
}

// A visit is preselected only when nothing suggests its fee was taken already.
export function defaultVisit(
  today: readonly Choice[],
  coming: readonly Choice[],
  ledger: FeeLedger,
): string {
  const states = today.map((visit) => ({
    id: visit.id,
    state: checkFee(ledger, visitTarget(visit)).state,
  }))
  const free = states.find((row) => row.state === "none")
  if (free !== undefined) return free.id
  if (states.some((row) => row.state !== "recorded")) return UNCHOSEN
  if (states[0] !== undefined) return states[0].id
  return coming.length === 0 ? NO_VISIT : UNCHOSEN
}
