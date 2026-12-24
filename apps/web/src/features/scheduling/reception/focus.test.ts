import { afterEach, describe, expect, it, vi } from "vitest"
import { focusCard } from "./focus.ts"

// The test runtime has no DOM, so these stand in for the few calls used.
function control(shown = true) {
  return { focus: vi.fn(), offsetParent: shown ? {} : null }
}

describe("keyboard place", () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it("carries on from another card when this one left the board", () => {
    vi.useFakeTimers()
    const other = control()
    vi.stubGlobal("document", {
      querySelector: (selector: string) =>
        selector === '[data-board-card] [aria-haspopup="menu"]' ? other : null,
    })
    focusCard("gone")
    vi.runAllTimers()
    expect(other.focus).toHaveBeenCalledOnce()
  })
})
