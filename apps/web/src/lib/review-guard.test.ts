import { describe, expect, it } from "vitest"
import { ARM_MS, tooSoon } from "./review-guard.tsx"

describe("a review step right after it opens", () => {
  it("ignores the second click of a double click", () => {
    expect(tooSoon(1000, 1000 + ARM_MS * 3, 2)).toBe(true)
  })

  it("ignores any press before it could be read", () => {
    expect(tooSoon(1000, 1100, 1)).toBe(true)
    // A keyboard press counts no clicks.
    expect(tooSoon(1000, 1100, 0)).toBe(true)
  })

  it("takes a press made after that", () => {
    expect(tooSoon(1000, 1000 + ARM_MS, 1)).toBe(false)
    expect(tooSoon(1000, 1000 + ARM_MS, 0)).toBe(false)
  })
})
