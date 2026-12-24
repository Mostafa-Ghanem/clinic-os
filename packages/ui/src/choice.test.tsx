import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { Choice } from "./choice.tsx"
import { Combobox, type ComboboxOption, nextOption } from "./combobox.tsx"

const options: readonly ComboboxOption[] = [
  { id: "a", label: "منى", group: "مرضى", disabled: true },
  { id: "b", label: "سارة", detail: "01000000001", group: "مرضى" },
  { id: "c", label: "المواعيد", group: "صفحات" },
]

describe("Choice", () => {
  it("is a named group of radio inputs, so forms and arrow keys work", () => {
    const markup = renderToStaticMarkup(
      <Choice
        legend="النوع"
        value="b"
        onChange={() => {}}
        error="اختر نوعًا"
        options={[
          { value: "a", label: "كشف" },
          { value: "b", label: "متابعة" },
        ]}
      />,
    )
    expect(markup).toContain("<fieldset")
    expect(markup).toContain(">النوع</legend>")
    expect(markup.match(/type="radio"/g)).toHaveLength(2)
    expect(markup.match(/checked=""/g)).toHaveLength(1)
    expect(markup).toContain('role="alert"')
    expect(markup).toContain("aria-describedby")
    expect(markup).toContain("min-h-11")
  })
})

describe("Combobox", () => {
  it("moves over disabled options and wraps", () => {
    expect(nextOption(options, 1, 1)).toBe(2)
    expect(nextOption(options, 2, 1)).toBe(1)
    expect(nextOption(options, 1, -1)).toBe(2)
    expect(nextOption([{ id: "x", label: "x", disabled: true }], 0, 1)).toBe(-1)
    expect(nextOption([], 0, 1)).toBe(-1)
  })

  it("starts on the first option that can be picked and names each group once", () => {
    const markup = renderToStaticMarkup(
      <Combobox
        label="بحث"
        query=""
        onQueryChange={() => {}}
        options={options}
        onPick={() => {}}
        emptyLabel="لا نتائج"
        alwaysOpen
      />,
    )
    const field = /<input[^>]*>/.exec(markup)?.[0] ?? ""
    const active = /aria-activedescendant="([^"]+)"/.exec(field)?.[1]
    expect(field).toContain('role="combobox"')
    expect(active?.endsWith("-b")).toBe(true)
    expect(markup).toContain(`id="${active}"`)
    expect(markup.match(/>مرضى</g)).toHaveLength(1)
    expect(markup).toContain('aria-disabled="true"')
  })

  it("says it is loading instead of saying nothing was found", () => {
    const markup = renderToStaticMarkup(
      <Combobox
        label="بحث"
        query="من"
        onQueryChange={() => {}}
        options={[]}
        onPick={() => {}}
        emptyLabel="لا نتائج"
        busyLabel="جارٍ البحث"
        alwaysOpen
      />,
    )
    expect(markup).toContain("جارٍ البحث")
    expect(markup).not.toContain("لا نتائج")
  })
})
