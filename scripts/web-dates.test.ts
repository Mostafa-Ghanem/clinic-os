import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

import { describe, expect, it } from "vitest"

const source = join(import.meta.dirname, "../apps/web/src")

// A localized date or time holds Arabic words, so forcing it left to right
// reorders it on screen and on paper ("2026، 00:37 24").
const forcedLeftToRight =
  /dir="ltr"[^<>]*>\s*\{\s*format(CairoDateTime|CairoTime|CalendarDate)\b/

describe("localized dates and times", () => {
  it("are never forced left to right", () => {
    const offenders = readdirSync(source, { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".tsx") && !file.endsWith(".test.tsx"))
      .filter((file) =>
        forcedLeftToRight.test(readFileSync(join(source, file), "utf8")),
      )
    expect(offenders).toEqual([])
  })
})
