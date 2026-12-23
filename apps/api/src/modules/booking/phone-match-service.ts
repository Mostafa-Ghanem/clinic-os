import type { Id, Instant } from "@clinic-os/shared/base"
import type {
  BookingPhoneMatchAction,
  BookingPhoneMatchItem,
  BookingPhoneMatchRefusal,
} from "@clinic-os/shared/booking"
import { AppError } from "../../lib/http.ts"
import type { TenantContext } from "../../lib/tenancy.ts"
import { lockAppointment } from "../appointments/mutation-repo.ts"
import {
  appendMatchAudit,
  findMatchAppointment,
  hasPatientRecords,
  listMatches,
  lockMatches,
  lockPatientPhones,
  moveAppointment,
  type PhoneMatchRow,
  setMatchStatus,
} from "./phone-match-repo.ts"

const UNDO_WINDOW_MS = 24 * 60 * 60_000
const MOVABLE_STATUSES: ReadonlySet<string> = new Set([
  "booked",
  "confirmed",
  "arrived",
])

export interface PhoneMatchResolution {
  readonly id: Id
  readonly status: PhoneMatchRow["status"]
  readonly appointmentId: Id
  readonly patientId: Id
}

function refuse(reason: BookingPhoneMatchRefusal): AppError {
  return new AppError("CONFLICT", [{ path: "body.action", code: reason }])
}

export async function listPhoneMatches(
  scope: TenantContext,
  now: Instant,
): Promise<BookingPhoneMatchItem[]> {
  const since = new Date(Date.parse(now) - UNDO_WINDOW_MS).toISOString()
  const rows = await listMatches(scope, since)
  const linked = new Set(
    rows
      .filter((row) => row.status === "linked")
      .map((row) => row.appointmentId),
  )
  // A link closes the booking's other matches; undoing the link reopens them.
  return rows
    .filter(
      (row) => row.status !== "dismissed" || !linked.has(row.appointmentId),
    )
    .map(({ newPatientPhone, matchedPatientPhone, ...row }) => ({
      ...row,
      startsAt: new Date(row.startsAt).toISOString(),
      createdAt: new Date(row.createdAt).toISOString(),
      phoneE164: matchedPatientPhone,
      phoneChanged:
        matchedPatientPhone === null || matchedPatientPhone !== newPatientPhone,
    }))
}

export async function resolvePhoneMatch(
  scope: TenantContext,
  matchId: Id,
  action: BookingPhoneMatchAction,
  options: { readonly now: Instant; readonly newId: () => Id },
): Promise<PhoneMatchResolution> {
  const { now, newId } = options
  const appointmentId = await findMatchAppointment(scope, matchId)
  if (appointmentId === undefined) throw new AppError("NOT_FOUND")
  // Appointment first, as in every other appointment change, then its matches.
  const appointment = await lockAppointment(scope, appointmentId)
  const matches = await lockMatches(scope, appointmentId)
  const match = matches.find((row) => row.id === matchId)
  if (match === undefined) throw new AppError("NOT_FOUND")

  const audit = (event: string, extra: Record<string, unknown> = {}) =>
    appendMatchAudit(scope, {
      id: newId(),
      appointmentId,
      diffJson: {
        source: `reception_phone_match_${event}`,
        matchId: match.id,
        ...extra,
      },
      now,
    })
  const move = async (fromPatientId: Id, toPatientId: Id) => {
    if (appointment === undefined || !MOVABLE_STATUSES.has(appointment.status))
      throw refuse("appointment_closed")
    if (await hasPatientRecords(scope, appointmentId))
      throw refuse("has_records")
    const moved = await moveAppointment(scope, {
      appointmentId,
      fromPatientId,
      toPatientId,
      now,
    })
    if (!moved) throw refuse("already_resolved")
  }
  const result = (
    status: PhoneMatchRow["status"],
    patientId: Id,
  ): PhoneMatchResolution => ({
    id: match.id,
    status,
    appointmentId,
    patientId,
  })

  if (action === "undo") {
    if (match.status === "pending") throw refuse("not_resolved")
    if (match.status === "dismissed") {
      if (matches.some((row) => row.status === "linked"))
        throw refuse("already_resolved")
      await setMatchStatus(scope, [match.id], "pending", now)
      await audit("undo", { fromStatus: "dismissed" })
      return result("pending", match.newPatientId)
    }
    const phones = await lockPatientPhones(scope, [match.newPatientId])
    if (!phones.has(match.newPatientId)) throw new AppError("NOT_FOUND")
    await move(match.matchedPatientId, match.newPatientId)
    const closedTogether = matches.filter(
      (row) =>
        row.id === match.id ||
        (row.status === "dismissed" && row.resolvedAt === match.resolvedAt),
    )
    await setMatchStatus(
      scope,
      closedTogether.map((row) => row.id),
      "pending",
      now,
    )
    await audit("undo", {
      fromStatus: "linked",
      fromPatientId: match.matchedPatientId,
      toPatientId: match.newPatientId,
    })
    return result("pending", match.newPatientId)
  }

  if (match.status !== "pending") throw refuse("already_resolved")
  if (action === "dismiss") {
    await setMatchStatus(scope, [match.id], "dismissed", now)
    await audit("dismiss")
    return result("dismissed", match.newPatientId)
  }

  const phones = await lockPatientPhones(scope, [
    match.newPatientId,
    match.matchedPatientId,
  ])
  if (!phones.has(match.newPatientId) || !phones.has(match.matchedPatientId))
    throw new AppError("NOT_FOUND")
  const phone = phones.get(match.matchedPatientId)
  if (!phone || phone !== phones.get(match.newPatientId))
    throw refuse("phone_changed")
  await move(match.newPatientId, match.matchedPatientId)
  await setMatchStatus(scope, [match.id], "linked", now)
  await setMatchStatus(
    scope,
    matches
      .filter((row) => row.status === "pending" && row.id !== match.id)
      .map((row) => row.id),
    "dismissed",
    now,
  )
  await audit("link", {
    fromPatientId: match.newPatientId,
    toPatientId: match.matchedPatientId,
  })
  return result("linked", match.matchedPatientId)
}
