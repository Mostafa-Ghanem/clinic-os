import { describe, expect, it } from "vitest"
import { endedText } from "./ended.tsx"

describe("who ended a visit", () => {
  it("names the person, their role and the time in Cairo", () => {
    const text = endedText("en", {
      name: "Synthetic Desk",
      role: "secretary",
      at: "2026-01-07T06:00:00.000Z",
    })
    expect(text).toContain("Synthetic Desk (")
    expect(text).toContain("8:00")
  })

  it("still names the person when no role was recorded", () => {
    const text = endedText("ar", {
      name: "طبيب",
      role: null,
      at: "2026-01-07T06:00:00.000Z",
    })
    expect(text).toContain("طبيب")
    expect(text).not.toContain("(")
  })
})
