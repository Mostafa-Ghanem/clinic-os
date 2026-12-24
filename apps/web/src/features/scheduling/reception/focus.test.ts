import { afterEach, describe, expect, it, vi } from "vitest"
import { focusCard, focusDialogClose } from "./focus.ts"

// The test runtime has no DOM, so these stand in for the few calls used.
function control(shown = true) {
  return { focus: vi.fn(), offsetParent: shown ? {} : null }
}

describe("keyboard place", () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it("moves a confirmation to the dialog's close button, after the menu has closed", () => {
    vi.useFakeTimers()
    const destructive = control()
    const safe = control()
    const dialog = { querySelectorAll: () => [destructive, safe] }
    focusDialogClose({ closest: () => dialog } as unknown as HTMLElement)

    expect(safe.focus).not.toHaveBeenCalled()
    vi.runAllTimers()
    expect(safe.focus).toHaveBeenCalledOnce()
    expect(destructive.focus).not.toHaveBeenCalled()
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
