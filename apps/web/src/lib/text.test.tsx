import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { Code, LocalDate } from "./text.tsx"

describe("LocalDate", () => {
  it("shows Cairo time in the reader's language and never forces it left to right", () => {
    const value = "2026-12-24T22:30:00.000Z"
    const ar = renderToStaticMarkup(
      <LocalDate locale="ar" value={value} format="dateTime" />,
    )
    // 22:30 UTC is already the next day in Cairo.
    expect(ar).toContain("25")
    expect(ar).toContain("ديسمبر")
    expect(ar).toContain("00:30")
    expect(ar).toContain(`dateTime="${value}"`)
    expect(ar).not.toContain('dir="ltr"')
    expect(
      renderToStaticMarkup(
        <LocalDate locale="en" value={value} format="time" />,
      ),
    ).toContain(">00:30<")
  })

  it("keeps a calendar day as it was entered", () => {
    expect(
      renderToStaticMarkup(
        <LocalDate locale="en" value="1990-01-01" format="calendar" />,
      ),
    ).toContain("January 1, 1990")
  })
})

describe("Code", () => {
  it("isolates an identifier left to right", () => {
    expect(renderToStaticMarkup(<Code>+201000000001</Code>)).toBe(
      '<bdi dir="ltr">+201000000001</bdi>',
    )
  })
})
