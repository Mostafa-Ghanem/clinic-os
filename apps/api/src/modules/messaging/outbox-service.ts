import type { Id, Instant, Mobile } from "@clinic-os/shared/base"
import { instantSchema } from "@clinic-os/shared/base"
import {
  planAppointmentMessages,
  type ReminderKind,
} from "@clinic-os/shared/reminders"
import type {
  AppointmentSnapshot,
  OutboxRepository,
  OutboxScope,
  PendingOutbound,
} from "./outbox-repo.ts"
import type { PreferencesRepository } from "./preferences-repo.ts"

export interface ClinicMessagingSettings {
  readonly remindersEnabled: boolean
  readonly reminderChannel: "chat" | "sms"
}

export interface ReconcileAppointmentInput {
  readonly appointmentId: Id
  readonly now: Instant
  readonly settings: ClinicMessagingSettings
  readonly newlyConfirmed?: boolean
  readonly verifiedBookingPhone?: Mobile
}

export interface OutboxServiceDependencies {
  readonly repository: OutboxRepository
  readonly getPreference: PreferencesRepository["read"]
  readonly newId: () => Id
}

function keyFor(appointment: AppointmentSnapshot, kind: ReminderKind): string {
  return kind === "booking_confirmation"
    ? `${appointment.id}:booking_confirmation`
    : `${appointment.id}:${appointment.startsAt}:${kind}`
}

function keepPending(
  appointment: AppointmentSnapshot,
  pending: PendingOutbound,
  now: Instant,
  channel: ClinicMessagingSettings["reminderChannel"],
  remindersAllowed: boolean,
): boolean {
  const start = Date.parse(appointment.startsAt)
  if (
    appointment.status !== "confirmed" ||
    start <= Date.parse(now) ||
    pending.channel !== channel ||
    pending.idempotencyKey !== keyFor(appointment, pending.kind)
  )
    return false
  if (pending.kind === "booking_confirmation") return true
  if (!remindersAllowed || pending.toE164 !== appointment.phoneE164)
    return false
  return (
    Date.parse(now) <
    start - (pending.kind === "reminder_24h" ? 2 : 0) * 60 * 60_000
  )
}

export async function reconcileAppointment(
  scope: OutboxScope,
  input: ReconcileAppointmentInput,
  deps: OutboxServiceDependencies,
): Promise<void> {
  instantSchema.parse(input.now)
  const { repository, getPreference, newId } = deps
  const appointment = await repository.loadAppointment(
    scope,
    input.appointmentId,
  )
  if (appointment === undefined) return
  const preference =
    appointment.phoneE164 === null
      ? { optedIn: false, stoppedAt: null }
      : await getPreference(scope, appointment.phoneE164)
  const allowed =
    input.settings.remindersEnabled &&
    appointment.phoneE164 !== null &&
    preference.optedIn &&
    preference.stoppedAt === null
  const plan = planAppointmentMessages({
    appointmentId: appointment.id,
    startsAt: appointment.startsAt,
    now: input.now,
    status: appointment.status === "confirmed" ? "confirmed" : "booked",
    source: appointment.source === "online" ? "online" : "staff",
    newlyConfirmed: input.newlyConfirmed ?? false,
    remindersEnabled: input.settings.remindersEnabled,
    optedIn: allowed,
    stoppedAt: preference.stoppedAt,
  })
  const desired = new Map<string, PendingOutbound>()
  for (const row of await repository.listPending(scope, appointment.id)) {
    if (
      keepPending(
        appointment,
        row,
        input.now,
        input.settings.reminderChannel,
        allowed,
      )
    ) {
      desired.set(`${row.channel}:${row.idempotencyKey}`, row)
    }
  }
  for (const message of plan) {
    const toE164 =
      message.kind === "booking_confirmation"
        ? (input.verifiedBookingPhone ??
          (allowed ? appointment.phoneE164 : null))
        : allowed
          ? appointment.phoneE164
          : null
    if (toE164 === null) continue
    const row: PendingOutbound = {
      id: newId(),
      kind: message.kind,
      channel: input.settings.reminderChannel,
      toE164,
      idempotencyKey: message.idempotencyKey,
      scheduledAt: message.scheduledAt,
    }
    desired.set(
      `${row.channel}:${row.idempotencyKey}`,
      desired.get(`${row.channel}:${row.idempotencyKey}`) ?? row,
    )
  }
  await repository.syncPending(
    scope,
    appointment.id,
    [...desired.values()],
    input.now,
  )
}

export async function reconcileRepairPage(
  scope: OutboxScope,
  input: {
    readonly afterId: Id | null
    readonly limit: number
    readonly now: Instant
    readonly settings: ClinicMessagingSettings
  },
  deps: OutboxServiceDependencies,
): Promise<{ readonly processed: number; readonly nextCursor: Id | null }> {
  instantSchema.parse(input.now)
  await deps.repository.expirePendingOtps(scope, input.now, input.limit)
  const page = await deps.repository.listRepairPage(
    scope,
    input.afterId,
    input.limit,
  )
  for (const appointmentId of page.appointmentIds) {
    await reconcileAppointment(scope, { ...input, appointmentId }, deps)
  }
  return { processed: page.appointmentIds.length, nextCursor: page.nextCursor }
}
