import { describe, expect, it } from "vitest"
import { renderApp, signedInClient } from "../../test-app.tsx"
import { searchScope } from "./dialog.tsx"

describe("quick search", () => {
  it("asks only for what the role may read", () => {
    expect(searchScope("doctor")).toEqual({ patients: true, drugs: true })
    expect(searchScope("secretary")).toEqual({ patients: true, drugs: false })
    expect(searchScope("accountant").drugs).toBe(false)
  })

  it("has a named button with its shortcut in the staff bar", async () => {
    const page = await renderApp("/app", signedInClient("owner"))
    expect(page).toContain('aria-label="بحث"')
    expect(page).toContain('aria-keyshortcuts="Control+K Meta+K"')
  })

  it("is not offered on a patient's page", async () => {
    const page = await renderApp("/previsit", signedInClient("owner"))
    expect(page).not.toContain("aria-keyshortcuts")
  })
})
