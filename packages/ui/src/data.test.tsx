import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import {
  DataTable,
  DatePicker,
  daysInMonth,
  resolveDateChange,
} from "./data.tsx"

describe("daysInMonth and date transitions", () => {
  it.each<[number, number, number]>([
    [2024, 2, 29],
    [2026, 2, 28],
    [2000, 2, 29],
    [1900, 2, 28],
    [2026, 4, 30],
  ])("daysInMonth(%d, %d) -> %d", (year, month, expected) => {
    expect(daysInMonth(year, month)).toBe(expected)
  })

  it("clamps day on month/year change and emits only complete valid dates", () => {
    const clampedYear = resolveDateChange(
      { year: "2024", month: "2", day: "29" },
      "year",
      "2026",
    )
    expect(clampedYear).toEqual({
      parts: { year: "2026", month: "2", day: "28" },
      value: "2026-02-28",
    })

    const clampedMonth = resolveDateChange(
      { year: "2026", month: "1", day: "31" },
      "month",
      "4",
    )
    expect(clampedMonth).toEqual({
      parts: { year: "2026", month: "4", day: "30" },
      value: "2026-04-30",
    })

    const incomplete = resolveDateChange(
      { year: "2024", month: "2", day: "29" },
      "day",
      "",
    )
    expect(incomplete).toEqual({
      parts: { year: "2024", month: "2", day: "" },
      value: null,
    })
  })
})

describe("DatePicker (SSR)", () => {
  it("renders 2024-02-29 in Arabic with فبراير and three accessible labels inside a fieldset", () => {
    const markup = renderToStaticMarkup(
      <DatePicker
        id="dob"
        value="2024-02-29"
        onChange={() => {}}
        locale="ar"
        minYear={2020}
        maxYear={2026}
        labels={{ day: "اليوم", month: "الشهر", year: "السنة", choose: "اختر" }}
      />,
    )

    expect(markup).toContain("<fieldset")
    expect(markup).toContain('<label for="dob-day"')
    expect(markup).toContain(">اليوم</label>")
    expect(markup).toContain('<label for="dob-month"')
    expect(markup).toContain(">الشهر</label>")
    expect(markup).toContain('<label for="dob-year"')
    expect(markup).toContain(">السنة</label>")
    expect(markup).toContain('<option value="2" selected="">فبراير</option>')
    expect(markup).toContain('<option value="29" selected="">29</option>')
    expect(markup).not.toContain('<option value="30"')
    expect(markup).toContain('<option value="2024" selected="">2024</option>')
  })
})

describe("DataTable (SSR)", () => {
  const columns = [
    {
      key: "name",
      label: "الخدمة",
      cell: (row: { id: string; name: string; price: string }) => row.name,
    },
    {
      key: "price",
      label: "السعر",
      cell: (row: { id: string; name: string; price: string }) => row.price,
    },
  ]

  it("renders table caption, scope=col headers, and row cells when non-empty", () => {
    const markup = renderToStaticMarkup(
      <DataTable
        caption="الخدمات"
        emptyLabel="لا توجد نتائج"
        columns={columns}
        rows={[{ id: "1", name: "كشف", price: "250" }]}
        getRowKey={(row) => row.id}
      />,
    )

    expect(markup).toContain("<table")
    expect(markup).toContain("<caption")
    expect(markup).toContain(">الخدمات</caption>")
    expect(markup).toContain('scope="col"')
    expect(markup).toContain(">الخدمة</th>")
    expect(markup).toContain(">كشف</td>")
    expect(markup).not.toContain("لا توجد نتائج")
  })

  it("renders empty state spanning all columns with colSpan=2", () => {
    const markup = renderToStaticMarkup(
      <DataTable
        caption="الخدمات"
        emptyLabel="لا توجد نتائج"
        columns={columns}
        rows={[]}
        getRowKey={(row: { id: string; name: string; price: string }) => row.id}
      />,
    )

    expect(markup).toContain('colSpan="2"')
    expect(markup).toContain("لا توجد نتائج")
  })
})
