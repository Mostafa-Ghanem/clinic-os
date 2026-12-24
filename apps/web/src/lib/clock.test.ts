import { afterEach, describe, expect, it, vi } from "vitest"
import { watchClock } from "./clock.ts"

afterEach(() => vi.useRealTimers())

describe("the clock of an open screen", () => {
  it("moves while the screen stays open, and stops with it", () => {
    vi.useFakeTimers({ now: new Date("2026-01-07T07:00:00.000Z") })
    const seen: string[] = []
    const stop = watchClock((now) => seen.push(now))
    vi.advanceTimersByTime(60_000)
    expect(seen).toEqual([
      "2026-01-07T07:00:30.000Z",
      "2026-01-07T07:01:00.000Z",
    ])
    stop()
    vi.advanceTimersByTime(60_000)
    expect(seen).toHaveLength(2)
  })
})
