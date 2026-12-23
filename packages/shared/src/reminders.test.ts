import { describe, expect, it } from "vitest"
import {
  cairoAppointmentTime,
  planAppointmentMessages,
  type ReminderPlanInput,
} from "./reminders.ts"

const base: ReminderPlanInput = {
  appointmentId: "synthetic-appointment",
  startsAt: "2026-01-07T07:00:00.000Z",
  now: "2026-01-06T07:00:00.000Z",
  status: "confirmed",
  source: "online",
  newlyConfirmed: true,
  remindersEnabled: true,
  optedIn: true,
  stoppedAt: null,
}

function plan(overrides: Partial<ReminderPlanInput> = {}) {
  return planAppointmentMessages({ ...base, ...overrides })
}

describe("Cairo appointment display", () => {
  it("shows winter and summer offsets", () => {
    expect(cairoAppointmentTime("2026-01-07T07:00:00.000Z")).toEqual({
      cairoDate: "2026-01-07",
      cairoTime: "09:00",
    })
    expect(cairoAppointmentTime("2026-07-07T07:00:00.000Z")).toEqual({
      cairoDate: "2026-07-07",
      cairoTime: "10:00",
    })
  })

  it("formats both Cairo DST transitions from UTC instants", () => {
    expect(cairoAppointmentTime("2026-04-23T21:59:00.000Z")).toEqual({
      cairoDate: "2026-04-23",
      cairoTime: "23:59",
    })
    expect(cairoAppointmentTime("2026-04-23T22:00:00.000Z")).toEqual({
      cairoDate: "2026-04-24",
      cairoTime: "01:00",
    })
    expect(cairoAppointmentTime("2026-10-29T20:15:00.000Z")).toEqual(
      cairoAppointmentTime("2026-10-29T21:15:00.000Z"),
    )
  })
})

describe("appointment message planner", () => {
  it("includes confirmation and exactly due 24h reminder", () => {
    expect(
      plan().map(({ kind, scheduledAt }) => ({ kind, scheduledAt })),
    ).toEqual([
      { kind: "booking_confirmation", scheduledAt: "2026-01-06T07:00:00.000Z" },
      { kind: "reminder_24h", scheduledAt: "2026-01-06T07:00:00.000Z" },
      { kind: "reminder_2h", scheduledAt: "2026-01-07T05:00:00.000Z" },
    ])
    expect(plan()[1]?.idempotencyKey).toBe(
      "synthetic-appointment:2026-01-07T07:00:00.000Z:reminder_24h",
    )
  })

  it("skips elapsed windows and includes an exactly due 2h reminder", () => {
    expect(
      plan({ now: "2026-01-07T05:00:00.000Z" }).map((item) => item.kind),
    ).toEqual(["booking_confirmation", "reminder_2h"])
    expect(
      plan({ now: "2026-01-07T06:00:00.000Z" }).map((item) => item.kind),
    ).toEqual(["booking_confirmation"])
    expect(plan({ now: base.startsAt })).toEqual([])
  })

  it("never creates historical confirmations", () => {
    expect(plan({ newlyConfirmed: false }).map((item) => item.kind)).toEqual([
      "reminder_24h",
      "reminder_2h",
    ])
    expect(plan({ source: "staff" }).map((item) => item.kind)).toEqual([
      "reminder_24h",
      "reminder_2h",
    ])
  })

  it("uses the original key after moving back to an earlier start", () => {
    const original = plan()[1]?.idempotencyKey
    const moved = plan({ startsAt: "2026-01-08T07:00:00.000Z" })[1]
      ?.idempotencyKey
    expect(moved).not.toBe(original)
    expect(plan()[1]?.idempotencyKey).toBe(original)
  })

  it("excludes inactive appointments and unauthorized reminders", () => {
    expect(plan({ status: "cancelled" })).toEqual([])
    expect(plan({ status: "booked" })).toEqual([])
    expect(plan({ remindersEnabled: false }).map((item) => item.kind)).toEqual([
      "booking_confirmation",
    ])
    expect(plan({ optedIn: false }).map((item) => item.kind)).toEqual([
      "booking_confirmation",
    ])
    expect(
      plan({ stoppedAt: "2026-01-01T00:00:00.000Z" }).map((item) => item.kind),
    ).toEqual(["booking_confirmation"])
  })
})
