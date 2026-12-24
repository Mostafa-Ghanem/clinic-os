import { describe, expect, it } from "vitest"
import { followedDay } from "./work-day.tsx"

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
