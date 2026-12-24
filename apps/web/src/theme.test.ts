import { readFile } from "node:fs/promises"
import { describe, expect, it } from "vitest"
import { initialTheme, savedTheme, saveTheme } from "./theme.ts"

const styles = await readFile(new URL("./styles.css", import.meta.url), "utf8")

function tokens(block: string): Record<string, string> {
  return Object.fromEntries(
    [...block.matchAll(/--([a-z-]+): (#[0-9a-f]{6});/g)].map((match) => [
      match[1] ?? "",
      match[2] ?? "",
    ]),
  )
}

function luminance(hex: string): number {
  const channel = (start: number) => {
    const value = Number.parseInt(hex.slice(start, start + 2), 16) / 255
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5)
}

function contrast(a: string, b: string): number {
  const [low = 0, high = 0] = [luminance(a), luminance(b)].sort((x, y) => x - y)
  return (high + 0.05) / (low + 0.05)
}

const light = tokens(/:root \{([^}]*)\}/.exec(styles)?.[1] ?? "")
const dark = tokens(/data-theme="dark"\] \{([^}]*)\}/.exec(styles)?.[1] ?? "")

const TEXT_PAIRS = [
  ["ink", "page"],
  ["ink", "surface"],
  ["ink", "sunken"],
  ["ink", "pri-soft"],
  ["muted", "page"],
  ["muted", "surface"],
  ["muted", "sunken"],
  ["pri", "surface"],
  ["pri", "page"],
  ["on-pri", "pri"],
  ["surface", "pri"],
  ["warn", "warn-soft"],
  ["danger", "surface"],
  ["danger", "danger-soft"],
  ["surface", "danger"],
  ["on-danger", "danger-solid"],
  ["ok", "ok-soft"],
] as const

describe("design tokens", () => {
  it("defines the same tokens for light and dark", () => {
    expect(Object.keys(dark).sort()).toEqual(Object.keys(light).sort())
    expect(Object.keys(light)).toHaveLength(18)
  })

  it.each([
    ["light", light],
    ["dark", dark],
  ])("keeps %s text at 4.5:1 and field edges at 3:1", (_name, theme) => {
    for (const [text, ground] of TEXT_PAIRS) {
      const ratio = contrast(theme[text] ?? "", theme[ground] ?? "")
      expect(ratio, `${text} on ${ground}`).toBeGreaterThanOrEqual(4.5)
    }
    for (const ground of ["surface", "page"] as const) {
      const ratio = contrast(theme.field ?? "", theme[ground] ?? "")
      expect(ratio, `field on ${ground}`).toBeGreaterThanOrEqual(3)
    }
  })

  it("loads fonts from the app itself", () => {
    const urls = [...styles.matchAll(/url\("([^"]+)"\)/g)].map((m) => m[1])
    expect(urls).toHaveLength(4)
    expect(urls.every((url) => url?.startsWith("./fonts/"))).toBe(true)
  })
})

describe("the chosen theme", () => {
  it("follows the device until someone chooses", () => {
    expect(initialTheme(null, true)).toBe("dark")
    expect(initialTheme(null, false)).toBe("light")
    expect(initialTheme("light", true)).toBe("light")
  })

  it("is kept, and survives blocked storage", () => {
    const values = new Map<string, string>()
    const store = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => void values.set(key, value),
    }
    expect(savedTheme(store)).toBeNull()
    saveTheme("dark", store)
    expect(savedTheme(store)).toBe("dark")
    const blocked = {
      getItem: () => {
        throw new Error("blocked")
      },
      setItem: () => {
        throw new Error("blocked")
      },
    }
    expect(savedTheme(blocked)).toBeNull()
    expect(() => saveTheme("dark", blocked)).not.toThrow()
  })
})
