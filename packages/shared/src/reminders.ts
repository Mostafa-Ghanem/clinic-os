export type ReminderKind =
  "booking_confirmation" | "reminder_24h" | "reminder_2h"

export interface ReminderPlanInput {
  readonly appointmentId: string
  readonly startsAt: string
  readonly now: string
  readonly status:
    | "booked"
    | "confirmed"
    | "cancelled"
    | "completed"
    | "no_show"
  readonly source: "online" | "staff"
  readonly newlyConfirmed: boolean
  readonly remindersEnabled: boolean
  readonly optedIn: boolean
  readonly stoppedAt: string | null
}

export interface PlannedMessage {
  readonly kind: ReminderKind
  readonly idempotencyKey: string
  readonly scheduledAt: string
  readonly cairoDate: string
  readonly cairoTime: string
}

const HOUR_MS = 60 * 60_000
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
const cairoFormatter = new Intl.DateTimeFormat("en-US", {
  timeZone: "Africa/Cairo",
  calendar: "gregory",
  numberingSystem: "latn",
  hourCycle: "h23",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
})

function instant(value: string): number {
  const parsed = Date.parse(value)
  if (
    !INSTANT.test(value) ||
    Number.isNaN(parsed) ||
    new Date(parsed).toISOString() !== value
  ) {
    throw new RangeError("Invalid UTC instant")
  }
  return parsed
}

export function cairoAppointmentTime(startsAt: string): {
  readonly cairoDate: string
  readonly cairoTime: string
} {
  const parts = new Map<string, string>(
    cairoFormatter
      .formatToParts(new Date(instant(startsAt)))
      .map((part) => [part.type, part.value]),
  )
  const read = (key: string): string => {
    const value = parts.get(key)
    if (value === undefined) throw new Error("Missing Cairo time part")
    return value
  }
  return {
    cairoDate: `${read("year")}-${read("month")}-${read("day")}`,
    cairoTime: `${read("hour")}:${read("minute")}`,
  }
}

export function planAppointmentMessages(
  input: ReminderPlanInput,
): PlannedMessage[] {
  const startMs = instant(input.startsAt)
  const nowMs = instant(input.now)
  if (input.stoppedAt !== null) instant(input.stoppedAt)
  if (input.status !== "confirmed" || startMs <= nowMs) return []

  const display = cairoAppointmentTime(input.startsAt)
  const messages: PlannedMessage[] = []
  const add = (kind: ReminderKind, scheduledMs: number): void => {
    if (scheduledMs < nowMs) return
    messages.push({
      kind,
      idempotencyKey:
        kind === "booking_confirmation"
          ? `${input.appointmentId}:${kind}`
          : `${input.appointmentId}:${input.startsAt}:${kind}`,
      scheduledAt: new Date(scheduledMs).toISOString(),
      ...display,
    })
  }

  if (input.source === "online" && input.newlyConfirmed) {
    add("booking_confirmation", nowMs)
  }
  if (input.remindersEnabled && input.optedIn && input.stoppedAt === null) {
    add("reminder_24h", startMs - 24 * HOUR_MS)
    add("reminder_2h", startMs - 2 * HOUR_MS)
  }
  return messages
}
