const CAIRO_TIME_ZONE = "Africa/Cairo"
const MINUTE_MS = 60_000
const SAMPLE_STEP_MS = 6 * 60 * MINUTE_MS
const SAMPLE_RADIUS = 6
const MINUTES_PER_DAY = 24 * 60
const EXTRA_GRID_MIN = 5

const DATE_PATTERN = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/
const TIME_PATTERN = /^([0-9]{2}):([0-9]{2})$/
const INSTANT_PATTERN =
  /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z$/

const cairoFormatter = new Intl.DateTimeFormat("en-US", {
  timeZone: CAIRO_TIME_ZONE,
  calendar: "gregory",
  numberingSystem: "latn",
  hourCycle: "h23",
  year: "numeric",
  month: "numeric",
  day: "numeric",
  hour: "numeric",
  minute: "numeric",
  second: "numeric",
})

export interface CalendarDate {
  readonly year: number
  readonly month: number
  readonly day: number
}

export interface CairoDayBounds {
  readonly startsAt: string
  readonly endsAt: string
}

export interface WeeklyWindow {
  readonly weekday: number
  readonly startTime: string
  readonly endTime: string
  readonly slotMin: number
}

export type ScheduleException =
  | { readonly kind: "off" }
  | {
      readonly kind: "extra"
      readonly startTime: string
      readonly endTime: string
    }

export interface BusyInterval {
  readonly startsAt: string
  readonly endsAt: string
}

export interface FreeSlotsInput {
  readonly date: string
  readonly weekly: readonly WeeklyWindow[]
  readonly exceptions: readonly ScheduleException[]
  readonly busy: readonly BusyInterval[]
  readonly durationMin: number
  readonly now: string
}

export interface FreeSlot {
  readonly startsAt: string
  readonly endsAt: string
}

interface LocalFields {
  readonly year: number
  readonly month: number
  readonly day: number
  readonly hour: number
  readonly minute: number
}

interface SlotWindow {
  readonly startMin: number
  readonly endMin: number
  readonly grid: number
}

function epochFromLocalFields(fields: LocalFields): number {
  const date = new Date(0)
  date.setUTCFullYear(fields.year, fields.month - 1, fields.day)
  date.setUTCHours(fields.hour, fields.minute, 0, 0)
  return date.getTime()
}

function cairoFieldsAt(epochMs: number): LocalFields {
  const values = new Map<string, number>()
  for (const part of cairoFormatter.formatToParts(new Date(epochMs))) {
    if (part.type !== "literal") {
      values.set(part.type, Number(part.value))
    }
  }
  const read = (type: string): number => {
    const value = values.get(type)
    if (value === undefined || Number.isNaN(value)) {
      throw new Error(`Missing Cairo ${type}`)
    }
    return value
  }
  return {
    year: read("year"),
    month: read("month"),
    day: read("day"),
    hour: read("hour"),
    minute: read("minute"),
  }
}

function calendarDateOfEpoch(epochMs: number): CalendarDate {
  const date = new Date(epochMs)
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
  }
}

function formatCalendarDate(date: CalendarDate): string {
  const year = String(date.year).padStart(4, "0")
  const month = String(date.month).padStart(2, "0")
  const day = String(date.day).padStart(2, "0")
  return `${year}-${month}-${day}`
}

function parseCalendarDate(value: string): CalendarDate {
  const match = DATE_PATTERN.exec(value)
  if (match === null) {
    throw new RangeError(`Invalid calendar date: ${value}`)
  }
  const year = Number(match[1] ?? "")
  const month = Number(match[2] ?? "")
  const day = Number(match[3] ?? "")
  const parsed = calendarDateOfEpoch(
    epochFromLocalFields({ year, month, day, hour: 0, minute: 0 }),
  )
  if (
    year < 1 ||
    parsed.year !== year ||
    parsed.month !== month ||
    parsed.day !== day
  ) {
    throw new RangeError(`Invalid calendar date: ${value}`)
  }
  return { year, month, day }
}

function parseInstant(value: string): number {
  if (!INSTANT_PATTERN.test(value)) {
    throw new RangeError(`Invalid UTC instant: ${value}`)
  }
  const epochMs = Date.parse(value)
  if (Number.isNaN(epochMs) || new Date(epochMs).toISOString() !== value) {
    throw new RangeError(`Invalid UTC instant: ${value}`)
  }
  return epochMs
}

function toInstant(epochMs: number): string {
  return new Date(epochMs).toISOString()
}

function parseMinuteOfDay(value: string, allowEndOfDay: boolean): number {
  const match = TIME_PATTERN.exec(value)
  if (match === null) {
    throw new RangeError(`Invalid local time: ${value}`)
  }
  const hour = Number(match[1] ?? "")
  const minute = Number(match[2] ?? "")
  const total = hour * 60 + minute
  if (
    minute > 59 ||
    (total >= MINUTES_PER_DAY && !(allowEndOfDay && total === MINUTES_PER_DAY))
  ) {
    throw new RangeError(`Invalid local time: ${value}`)
  }
  return total
}

function isoWeekdayOf(date: CalendarDate): number {
  const dayOfWeek = new Date(
    epochFromLocalFields({ ...date, hour: 0, minute: 0 }),
  ).getUTCDay()
  return ((dayOfWeek + 6) % 7) + 1
}

function sampledOffsets(anchorMs: number): number[] {
  const offsets = new Set<number>()
  for (let step = -SAMPLE_RADIUS; step <= SAMPLE_RADIUS; step++) {
    const sampleMs = anchorMs + step * SAMPLE_STEP_MS
    const localMs = epochFromLocalFields(cairoFieldsAt(sampleMs))
    offsets.add(localMs - sampleMs)
  }
  return [...offsets]
}

function resolveLocalFields(fields: LocalFields): number | null {
  const anchorMs = epochFromLocalFields(fields)
  let earliest: number | null = null
  for (const offset of sampledOffsets(anchorMs)) {
    const candidateMs = anchorMs - offset
    const roundTripMs = epochFromLocalFields(cairoFieldsAt(candidateMs))
    if (
      roundTripMs === anchorMs &&
      (earliest === null || candidateMs < earliest)
    ) {
      earliest = candidateMs
    }
  }
  return earliest
}

function resolveMinuteOfDay(
  date: CalendarDate,
  minuteOfDay: number,
): number | null {
  return resolveLocalFields({
    year: date.year,
    month: date.month,
    day: date.day,
    hour: Math.floor(minuteOfDay / 60),
    minute: minuteOfDay % 60,
  })
}

export function cairoDate(instant: string): string {
  return formatCalendarDate(cairoFieldsAt(parseInstant(instant)))
}

// ISO weekday and wall-clock hour of an instant in Cairo.
export function cairoWeekdayHour(instant: string): {
  weekday: number
  hour: number
} {
  const fields = cairoFieldsAt(parseInstant(instant))
  return { weekday: isoWeekdayOf(fields), hour: fields.hour }
}

export function resolveCairoMinute(date: string, time: string): string | null {
  const calendarDate = parseCalendarDate(date)
  const minuteOfDay = parseMinuteOfDay(time, false)
  const epochMs = resolveMinuteOfDay(calendarDate, minuteOfDay)
  return epochMs === null ? null : toInstant(epochMs)
}

function firstRepresentableMinute(date: CalendarDate): number {
  for (let minute = 0; minute < MINUTES_PER_DAY; minute++) {
    const epochMs = resolveMinuteOfDay(date, minute)
    if (epochMs !== null) {
      return epochMs
    }
  }
  throw new Error(`No representable minute on ${formatCalendarDate(date)}`)
}

function nextCalendarDate(date: CalendarDate): CalendarDate {
  return calendarDateOfEpoch(
    epochFromLocalFields({ ...date, day: date.day + 1, hour: 0, minute: 0 }),
  )
}

export function cairoDayBounds(date: string): CairoDayBounds {
  const calendarDate = parseCalendarDate(date)
  return {
    startsAt: toInstant(firstRepresentableMinute(calendarDate)),
    endsAt: toInstant(firstRepresentableMinute(nextCalendarDate(calendarDate))),
  }
}

function assertServiceMinutes(value: number, label: string): void {
  if (!Number.isInteger(value) || value < 5 || value > 240 || value % 5 !== 0) {
    throw new RangeError(`${label} must be an integer from 5 to 240 by five`)
  }
}

function assertWindow(
  startTime: string,
  endTime: string,
): { startMin: number; endMin: number } {
  const startMin = parseMinuteOfDay(startTime, false)
  const endMin = parseMinuteOfDay(endTime, true)
  if (endMin <= startMin) {
    throw new RangeError(
      `Window must end after it starts: ${startTime}-${endTime}`,
    )
  }
  return { startMin, endMin }
}

export function freeSlots(input: FreeSlotsInput): FreeSlot[] {
  const date = parseCalendarDate(input.date)
  assertServiceMinutes(input.durationMin, "durationMin")
  const nowMs = parseInstant(input.now)
  const busy = input.busy.map((interval) => {
    const startMs = parseInstant(interval.startsAt)
    const endMs = parseInstant(interval.endsAt)
    if (endMs <= startMs) {
      throw new RangeError("Busy interval must end after it starts")
    }
    return { startMs, endMs }
  })

  const weekday = isoWeekdayOf(date)
  const windows: SlotWindow[] = []
  for (const row of input.weekly) {
    if (!Number.isInteger(row.weekday) || row.weekday < 1 || row.weekday > 7) {
      throw new RangeError("weekday must be an ISO weekday from 1 to 7")
    }
    assertServiceMinutes(row.slotMin, "slotMin")
    const { startMin, endMin } = assertWindow(row.startTime, row.endTime)
    if (row.weekday === weekday) {
      windows.push({ startMin, endMin, grid: row.slotMin })
    }
  }

  if (input.exceptions.some((exception) => exception.kind === "off")) {
    return []
  }
  for (const exception of input.exceptions) {
    if (exception.kind === "extra") {
      const { startMin, endMin } = assertWindow(
        exception.startTime,
        exception.endTime,
      )
      windows.push({ startMin, endMin, grid: EXTRA_GRID_MIN })
    }
  }

  // A local end of 24:00 is the exclusive end of this Cairo date, which is
  // the earliest representable minute of the next date (cairoDayBounds).
  const dayEndMs = firstRepresentableMinute(nextCalendarDate(date))
  const slots = new Map<number, number>()
  for (const window of windows) {
    for (
      let startMin = window.startMin;
      startMin + input.durationMin <= window.endMin;
      startMin += window.grid
    ) {
      const endMin = startMin + input.durationMin
      const startMs = resolveMinuteOfDay(date, startMin)
      const endMs =
        endMin === MINUTES_PER_DAY ? dayEndMs : resolveMinuteOfDay(date, endMin)
      if (
        startMs === null ||
        endMs === null ||
        endMs - startMs !== input.durationMin * MINUTE_MS ||
        startMs < nowMs ||
        busy.some(
          (interval) => startMs < interval.endMs && interval.startMs < endMs,
        )
      ) {
        continue
      }
      slots.set(startMs, endMs)
    }
  }

  return [...slots.entries()]
    .sort(([left], [right]) => left - right)
    .map(([startMs, endMs]) => ({
      startsAt: toInstant(startMs),
      endsAt: toInstant(endMs),
    }))
}
