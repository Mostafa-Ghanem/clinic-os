import { describe, expect, it, vi } from "vitest"
import { shouldBlockLeaving } from "./page.tsx"

function visit(unsaved: boolean, stay: boolean) {
  const confirmNavigation = vi.fn(() => !unsaved || !stay)
  return { hasUnsavedEdits: () => unsaved, confirmNavigation }
}

describe("leaving a visit page", () => {
  it("asks once for an unsaved prescription when the notes are saved", () => {
    const ask = vi.fn(() => false)
    expect(shouldBlockLeaving(visit(false, false), true, ask, "ar")).toBe(true)
    expect(ask).toHaveBeenCalledOnce()
    expect(
      shouldBlockLeaving(visit(false, false), true, () => true, "ar"),
    ).toBe(false)
  })

  it("leaves the question to the notes when they are unsaved too", () => {
    const ask = vi.fn(() => false)
    const notes = visit(true, true)
    expect(shouldBlockLeaving(notes, true, ask, "ar")).toBe(true)
    expect(notes.confirmNavigation).toHaveBeenCalledOnce()
    expect(ask).not.toHaveBeenCalled()
  })

  it("does not ask when nothing is unsaved", () => {
    const ask = vi.fn(() => false)
    expect(shouldBlockLeaving(visit(false, false), false, ask, "ar")).toBe(
      false,
    )
    expect(ask).not.toHaveBeenCalled()
  })
})
