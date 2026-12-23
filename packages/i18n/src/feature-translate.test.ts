import { describe, expect, it } from "vitest"
import { direction, featureTranslator, translate } from "./index.ts"

const arFixture: Record<string, string> = JSON.parse(
  '{"sample.greeting":"\\u0645\\u0631\\u062D\\u0628\\u0627"}',
)
const enFixture: Record<string, string> = JSON.parse(
  '{"sample.greeting":"Hello"}',
)

describe("featureTranslator", () => {
  const t = featureTranslator(arFixture, enFixture)

  it("resolves the Arabic value by default and when ar is requested", () => {
    expect(t(undefined, "sample.greeting")).toBe(arFixture["sample.greeting"])
    expect(t("ar", "sample.greeting")).toBe(arFixture["sample.greeting"])
  })

  it("resolves the English value when en is requested", () => {
    expect(t("en", "sample.greeting")).toBe("Hello")
  })

  it("rejects a key that is not in the feature dictionary at call time", () => {
    expect(() => t(undefined, "sample.missing")).toThrow(
      "Unknown feature translation key",
    )
  })

  it("rejects a dictionary pair whose keys do not match", () => {
    const arWithExtra: Record<string, string> = JSON.parse(
      '{"sample.greeting":"x","sample.extra":"y"}',
    )
    const enOnly: Record<string, string> = JSON.parse(
      '{"sample.greeting":"Hello"}',
    )
    expect(() => featureTranslator(arWithExtra, enOnly)).toThrow(
      "Feature translation keys must match",
    )
  })

  it("rejects a whitespace-only value at construction", () => {
    const enBlank: Record<string, string> = JSON.parse(
      '{"sample.greeting":"   "}',
    )
    expect(() => featureTranslator(arFixture, enBlank)).toThrow(
      "Feature translation values must not be blank",
    )
  })
})

describe("base translator preservation", () => {
  it("keeps direction and the forbidden error lookup", () => {
    expect(direction("ar")).toBe("rtl")
    expect(direction("en")).toBe("ltr")
    expect(translate("ar", "errors.forbidden").trim()).not.toBe("")
    expect(translate("en", "errors.forbidden").trim()).not.toBe("")
  })
})
