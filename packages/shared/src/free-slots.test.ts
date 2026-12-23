import { describe, expect, it } from "vitest"
import {
  cairoDate,
  cairoDayBounds,
  type FreeSlotsInput,
  freeSlots,
  resolveCairoMinute,
} from "./free-slots.ts"

const WEDNESDAY = "2026-01-07"
const WED_MORNING = {
  weekday: 3,
  startTime: "09:00",
  endTime: "10:00",
  slotMin: 15,
}
const BEFORE_OPENING = "2026-01-07T06:00:00.000Z"

function input(overrides: Partial<FreeSlotsInput> = {}): FreeSlotsInput {
  return {
    date: WEDNESDAY,
    weekly: [WED_MORNING],
    exceptions: [],
    busy: [],
    durationMin: 30,
    now: BEFORE_OPENING,
    ...overrides,
  }
}

function starts(slots: readonly { startsAt: string }[]): string[] {
  return slots.map((slot) => slot.startsAt)
}

describe("cairoDate", () => {
  it("returns the Cairo calendar date of an instant", () => {
    expect(cairoDate("2026-01-07T22:00:00.000Z")).toBe("2026-01-08")
    expect(cairoDate("2026-01-07T21:59:59.999Z")).toBe("2026-01-07")
  })

  it("rejects instants that are not canonical UTC milliseconds", () => {
    expect(() => cairoDate("2026-01-07T22:00:00Z")).toThrow(RangeError)
    expect(() => cairoDate("2026-01-07T22:00:00.000+02:00")).toThrow(RangeError)
    expect(() => cairoDate("2026-02-30T00:00:00.000Z")).toThrow(RangeError)
  })
})

describe("cairoDayBounds", () => {
  it("uses the midnight-to-midnight Cairo day in a normal winter week", () => {
    expect(cairoDayBounds("2026-01-07")).toEqual({
      startsAt: "2026-01-06T22:00:00.000Z",
      endsAt: "2026-01-07T22:00:00.000Z",
    })
  })

  it("starts at 01:00 on the spring-forward date and is 23 hours long", () => {
    const bounds = cairoDayBounds("2026-04-24")
    expect(bounds).toEqual({
      startsAt: "2026-04-23T22:00:00.000Z",
      endsAt: "2026-04-24T21:00:00.000Z",
    })
    expect(Date.parse(bounds.endsAt) - Date.parse(bounds.startsAt)).toBe(
      23 * 60 * 60_000,
    )
  })

  it("is 25 hours long on the fall-back date", () => {
    const bounds = cairoDayBounds("2026-10-29")
    expect(bounds).toEqual({
      startsAt: "2026-10-28T21:00:00.000Z",
      endsAt: "2026-10-29T22:00:00.000Z",
    })
    expect(Date.parse(bounds.endsAt) - Date.parse(bounds.startsAt)).toBe(
      25 * 60 * 60_000,
    )
  })

  it("rejects impossible calendar dates", () => {
    expect(() => cairoDayBounds("2026-02-29")).toThrow(RangeError)
    expect(() => cairoDayBounds("2026-1-07")).toThrow(RangeError)
  })
})

describe("resolveCairoMinute", () => {
  it("resolves a winter wall time at UTC plus two hours", () => {
    expect(resolveCairoMinute("2026-01-07", "09:00")).toBe(
      "2026-01-07T07:00:00.000Z",
    )
  })

  it("returns null for the skipped spring-forward minute and resolves 01:00", () => {
    expect(resolveCairoMinute("2026-04-24", "00:30")).toBeNull()
    expect(resolveCairoMinute("2026-04-24", "01:00")).toBe(
      "2026-04-23T22:00:00.000Z",
    )
  })

  it("chooses the earliest instant for the repeated fall-back wall time", () => {
    expect(resolveCairoMinute("2026-10-29", "23:15")).toBe(
      "2026-10-29T20:15:00.000Z",
    )
  })

  it("rejects malformed wall times and dates", () => {
    expect(() => resolveCairoMinute("2026-01-07", "9:00")).toThrow(RangeError)
    expect(() => resolveCairoMinute("2026-01-07", "24:00")).toThrow(RangeError)
    expect(() => resolveCairoMinute("2026-13-07", "09:00")).toThrow(RangeError)
  })
})

describe("freeSlots weekly grid", () => {
  it("produces the 15-minute grid starts for a 30-minute service", () => {
    expect(freeSlots(input())).toEqual([
      {
        startsAt: "2026-01-07T07:00:00.000Z",
        endsAt: "2026-01-07T07:30:00.000Z",
      },
      {
        startsAt: "2026-01-07T07:15:00.000Z",
        endsAt: "2026-01-07T07:45:00.000Z",
      },
      {
        startsAt: "2026-01-07T07:30:00.000Z",
        endsAt: "2026-01-07T08:00:00.000Z",
      },
    ])
  })

  it("keeps a slot whose end touches a busy interval and drops overlapping ones", () => {
    expect(
      starts(
        freeSlots(
          input({
            busy: [
              {
                startsAt: "2026-01-07T07:30:00.000Z",
                endsAt: "2026-01-07T07:45:00.000Z",
              },
            ],
          }),
        ),
      ),
    ).toEqual(["2026-01-07T07:00:00.000Z"])
    expect(
      starts(
        freeSlots(
          input({
            busy: [
              {
                startsAt: "2026-01-07T06:30:00.000Z",
                endsAt: "2026-01-07T07:00:00.000Z",
              },
            ],
          }),
        ),
      ),
    ).toEqual([
      "2026-01-07T07:00:00.000Z",
      "2026-01-07T07:15:00.000Z",
      "2026-01-07T07:30:00.000Z",
    ])
  })

  it("keeps only starts at or after now", () => {
    expect(
      starts(freeSlots(input({ now: "2026-01-07T07:15:00.000Z" }))),
    ).toEqual(["2026-01-07T07:15:00.000Z", "2026-01-07T07:30:00.000Z"])
    expect(
      starts(freeSlots(input({ now: "2026-01-07T07:16:00.000Z" }))),
    ).toEqual(["2026-01-07T07:30:00.000Z"])
  })

  it("returns nothing for a different weekday", () => {
    expect(freeSlots(input({ date: "2026-01-08" }))).toEqual([])
  })

  it("requires the full duration inside the window", () => {
    expect(starts(freeSlots(input({ durationMin: 60 })))).toEqual([
      "2026-01-07T07:00:00.000Z",
    ])
  })

  it("never duplicates repeated or overlapping windows", () => {
    expect(freeSlots(input({ weekly: [WED_MORNING, WED_MORNING] }))).toEqual(
      freeSlots(input()),
    )
    expect(
      starts(
        freeSlots(
          input({
            exceptions: [
              { kind: "extra", startTime: "09:00", endTime: "10:00" },
            ],
          }),
        ),
      ),
    ).toEqual([
      "2026-01-07T07:00:00.000Z",
      "2026-01-07T07:05:00.000Z",
      "2026-01-07T07:10:00.000Z",
      "2026-01-07T07:15:00.000Z",
      "2026-01-07T07:20:00.000Z",
      "2026-01-07T07:25:00.000Z",
      "2026-01-07T07:30:00.000Z",
    ])
  })

  it("sorts output ascending regardless of window order", () => {
    expect(
      starts(
        freeSlots(
          input({
            weekly: [
              { weekday: 3, startTime: "10:00", endTime: "10:30", slotMin: 15 },
              { weekday: 3, startTime: "09:00", endTime: "09:30", slotMin: 15 },
            ],
          }),
        ),
      ),
    ).toEqual(["2026-01-07T07:00:00.000Z", "2026-01-07T08:00:00.000Z"])
  })

  it("accepts a window that ends at local midnight", () => {
    expect(
      freeSlots(
        input({
          weekly: [
            { weekday: 3, startTime: "23:00", endTime: "24:00", slotMin: 15 },
          ],
          durationMin: 60,
        }),
      ),
    ).toEqual([
      {
        startsAt: "2026-01-07T21:00:00.000Z",
        endsAt: "2026-01-07T22:00:00.000Z",
      },
    ])
  })

  it("ends a 24:00 window at the next Cairo date start", () => {
    expect(
      freeSlots(
        input({
          weekly: [
            { weekday: 3, startTime: "23:00", endTime: "24:00", slotMin: 30 },
          ],
          durationMin: 30,
        }),
      ),
    ).toEqual([
      {
        startsAt: "2026-01-07T21:00:00.000Z",
        endsAt: "2026-01-07T21:30:00.000Z",
      },
      {
        startsAt: "2026-01-07T21:30:00.000Z",
        endsAt: "2026-01-07T22:00:00.000Z",
      },
    ])
  })

  it("uses the spring-forward next-date start when the next midnight does not exist", () => {
    // 2026-04-23 is a Thursday. Its next date starts at 01:00 EEST, which is 22:00Z.
    expect(
      freeSlots({
        date: "2026-04-23",
        weekly: [
          { weekday: 4, startTime: "23:00", endTime: "24:00", slotMin: 30 },
        ],
        exceptions: [],
        busy: [],
        durationMin: 30,
        now: BEFORE_OPENING,
      }),
    ).toEqual([
      {
        startsAt: "2026-04-23T21:00:00.000Z",
        endsAt: "2026-04-23T21:30:00.000Z",
      },
      {
        startsAt: "2026-04-23T21:30:00.000Z",
        endsAt: "2026-04-23T22:00:00.000Z",
      },
    ])
  })

  it("applies the 24:00 end rule to extra windows on the five-minute grid", () => {
    const slots = freeSlots(
      input({
        weekly: [],
        exceptions: [{ kind: "extra", startTime: "23:00", endTime: "24:00" }],
        durationMin: 30,
      }),
    )
    expect(slots).toHaveLength(7)
    expect(slots[0]).toEqual({
      startsAt: "2026-01-07T21:00:00.000Z",
      endsAt: "2026-01-07T21:30:00.000Z",
    })
    expect(slots[6]).toEqual({
      startsAt: "2026-01-07T21:30:00.000Z",
      endsAt: "2026-01-07T22:00:00.000Z",
    })
  })

  it("rejects 24:00 as a start and any end after 24:00", () => {
    expect(() =>
      freeSlots(
        input({
          weekly: [
            { weekday: 3, startTime: "24:00", endTime: "24:30", slotMin: 15 },
          ],
        }),
      ),
    ).toThrow(RangeError)
    expect(() =>
      freeSlots(
        input({
          weekly: [
            { weekday: 3, startTime: "23:00", endTime: "24:30", slotMin: 15 },
          ],
        }),
      ),
    ).toThrow(RangeError)
    expect(() =>
      freeSlots(
        input({
          exceptions: [{ kind: "extra", startTime: "24:00", endTime: "24:30" }],
        }),
      ),
    ).toThrow(RangeError)
  })
})

describe("freeSlots exceptions", () => {
  it("removes every slot on an off day, including extra windows", () => {
    expect(
      freeSlots(
        input({
          exceptions: [
            { kind: "off" },
            { kind: "extra", startTime: "10:00", endTime: "10:35" },
          ],
        }),
      ),
    ).toEqual([])
  })

  it("uses a five-minute grid for extra windows and ignores the weekly grid there", () => {
    expect(
      starts(
        freeSlots(
          input({
            weekly: [],
            exceptions: [
              { kind: "extra", startTime: "10:00", endTime: "10:35" },
            ],
          }),
        ),
      ),
    ).toEqual(["2026-01-07T08:00:00.000Z", "2026-01-07T08:05:00.000Z"])
  })
})

describe("freeSlots daylight-saving boundaries", () => {
  it("drops wall times that do not exist on the spring-forward date", () => {
    expect(
      freeSlots({
        date: "2026-04-24",
        weekly: [
          { weekday: 5, startTime: "00:30", endTime: "01:30", slotMin: 15 },
        ],
        exceptions: [],
        busy: [],
        durationMin: 15,
        now: BEFORE_OPENING,
      }),
    ).toEqual([
      {
        startsAt: "2026-04-23T22:00:00.000Z",
        endsAt: "2026-04-23T22:15:00.000Z",
      },
      {
        startsAt: "2026-04-23T22:15:00.000Z",
        endsAt: "2026-04-23T22:30:00.000Z",
      },
    ])
  })

  it("keeps each repeated fall-back wall time once with its earliest instant", () => {
    expect(
      freeSlots({
        date: "2026-10-29",
        weekly: [
          { weekday: 4, startTime: "23:00", endTime: "23:45", slotMin: 15 },
        ],
        exceptions: [],
        busy: [],
        durationMin: 15,
        now: "2026-10-28T00:00:00.000Z",
      }),
    ).toEqual([
      {
        startsAt: "2026-10-29T20:00:00.000Z",
        endsAt: "2026-10-29T20:15:00.000Z",
      },
      {
        startsAt: "2026-10-29T20:15:00.000Z",
        endsAt: "2026-10-29T20:30:00.000Z",
      },
      {
        startsAt: "2026-10-29T20:30:00.000Z",
        endsAt: "2026-10-29T20:45:00.000Z",
      },
    ])
  })

  it("discards intervals whose endpoints span a fall-back inconsistently", () => {
    expect(
      freeSlots({
        date: "2026-10-29",
        weekly: [
          { weekday: 4, startTime: "23:00", endTime: "24:00", slotMin: 60 },
        ],
        exceptions: [],
        busy: [],
        durationMin: 60,
        now: "2026-10-28T00:00:00.000Z",
      }),
    ).toEqual([])
  })
})

describe("freeSlots validation", () => {
  it.each([7, 0, 245, 30.5])("rejects service duration %s", (durationMin) => {
    expect(() => freeSlots(input({ durationMin }))).toThrow(RangeError)
  })

  it("rejects an invalid weekly grid, weekday or window", () => {
    expect(() =>
      freeSlots(input({ weekly: [{ ...WED_MORNING, slotMin: 7 }] })),
    ).toThrow(RangeError)
    expect(() =>
      freeSlots(input({ weekly: [{ ...WED_MORNING, weekday: 8 }] })),
    ).toThrow(RangeError)
    expect(() =>
      freeSlots(input({ weekly: [{ ...WED_MORNING, startTime: "10:00" }] })),
    ).toThrow(RangeError)
  })

  it("rejects an invalid extra window", () => {
    expect(() =>
      freeSlots(
        input({
          exceptions: [{ kind: "extra", startTime: "10:00", endTime: "09:00" }],
        }),
      ),
    ).toThrow(RangeError)
  })

  it("rejects malformed instants and inverted busy intervals", () => {
    expect(() => freeSlots(input({ now: "2026-01-07T06:00:00Z" }))).toThrow(
      RangeError,
    )
    expect(() =>
      freeSlots(
        input({
          busy: [
            {
              startsAt: "2026-01-07T07:30:00.000Z",
              endsAt: "2026-01-07T07:00:00.000Z",
            },
          ],
        }),
      ),
    ).toThrow(RangeError)
  })

  it("rejects an invalid date", () => {
    expect(() => freeSlots(input({ date: "2026-02-29" }))).toThrow(RangeError)
  })
})
