import { describe, expect, it } from "vitest"
import { followedDay, previousDay, someoneHere } from "./work-day.tsx"

const YESTERDAY = "2026-01-07"
const TODAY = "2026-01-08"

describe("the day a working screen shows at midnight", () => {
  it("stays while someone is waiting or in the room, or a dialog is open", () => {
    expect(followedDay(YESTERDAY, TODAY, { busy: true, dialog: false })).toBe(
      YESTERDAY,
    )
    expect(followedDay(YESTERDAY, TODAY, { busy: false, dialog: true })).toBe(
      YESTERDAY,
    )
  })

  it("moves to the new day when nothing holds it", () => {
    expect(followedDay(YESTERDAY, TODAY, { busy: false, dialog: false })).toBe(
      TODAY,
    )
  })
})

describe("what a screen opened after midnight looks for", () => {
  it("is yesterday, across a month and a year", () => {
    expect(previousDay(TODAY)).toBe(YESTERDAY)
    expect(previousDay("2026-03-01")).toBe("2026-02-28")
    expect(previousDay("2026-01-01")).toBe("2025-12-31")
  })

  it("is someone still waiting or in the room", () => {
    expect(someoneHere([{ status: "done" }, { status: "arrived" }])).toBe(true)
    expect(someoneHere([{ status: "in_room" }])).toBe(true)
    expect(someoneHere([{ status: "booked" }, { status: "done" }])).toBe(false)
    expect(someoneHere([])).toBe(false)
  })
})
