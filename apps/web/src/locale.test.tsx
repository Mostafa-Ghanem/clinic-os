import { afterEach, describe, expect, it, vi } from "vitest"
import { savedLocale, saveLocale } from "./locale.ts"
import { APP_CLINIC, renderApp } from "./test-app.tsx"

let pageLocale: "ar" | "en" = "ar"
vi.mock("./locale.ts", async (original) => ({
  ...(await original<typeof import("./locale.ts")>()),
  documentLocale: () => pageLocale,
}))

function memoryStore() {
  const values = new Map<string, string>()
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value)
    },
  }
}

const blockedStore = {
  getItem: () => {
    throw new Error("storage blocked")
  },
  setItem: () => {
    throw new Error("storage blocked")
  },
}

describe("the chosen language", () => {
  afterEach(() => {
    pageLocale = "ar"
  })

  it("starts in Arabic and is kept for the next page load", () => {
    const store = memoryStore()
    expect(savedLocale(store)).toBe("ar")
    expect(saveLocale("en", store)).toBe(true)
    expect(savedLocale(store)).toBe("en")
    expect(saveLocale("ar", store)).toBe(true)
    expect(savedLocale(store)).toBe("ar")
  })

  it("falls back to Arabic when the browser blocks storage", () => {
    expect(savedLocale(blockedStore)).toBe("ar")
    expect(saveLocale("en", blockedStore)).toBe(false)
    expect(saveLocale("en", null)).toBe(false)
  })
  it.each([
    "/app",
    `/app/clinics/${APP_CLINIC}/home`,
    `/app/clinics/${APP_CLINIC}/staff`,
    `/app/clinics/${APP_CLINIC}/hours`,
    `/app/clinics/${APP_CLINIC}/audit`,
    `/reception/clinics/${APP_CLINIC}/waiting-room`,
    `/reception/clinics/${APP_CLINIC}/cashbox`,
    "/app/patients",
  ])("shows one language, not a mix, on %s", async (path) => {
    pageLocale = "en"
    const markup = await renderApp(path, undefined, "en")
    expect(markup).toContain('aria-label="Account"')
    // The language button names Arabic in Arabic; no other Arabic may remain.
    const button = /<button[^>]*lang="ar"[^>]*>العربية<\/button>/
    expect(markup).toMatch(button)
    expect(markup.replace(button, "")).not.toMatch(/[\u0600-\u06ff]/)
  })
})
