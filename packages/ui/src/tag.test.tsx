import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { EmptyState, ErrorState, Loading } from "./states.tsx"
import { AllergyAlert, Tag } from "./tag.tsx"
import { groupByDate, Timeline, type TimelineItem } from "./timeline.tsx"

describe("AllergyAlert", () => {
  it("interrupts with every recorded allergy and its severity", () => {
    const markup = renderToStaticMarkup(
      <AllergyAlert
        state="recorded"
        title="حساسية"
        items={[
          { id: "1", name: "بنسلين", severity: "شديدة" },
          { id: "2", name: "أسبرين", severity: "خفيفة" },
        ]}
      />,
    )
    expect(markup).toContain('role="alert"')
    expect(markup).toContain("بنسلين (شديدة)")
    expect(markup).toContain("أسبرين (خفيفة)")
    expect(markup).toContain("bg-danger-solid")
  })

  it("always says something when there is no list to show", () => {
    for (const [state, role] of [
      ["none", "status"],
      ["unknown", "status"],
      ["loading", "status"],
      ["restricted", "note"],
    ] as const) {
      const markup = renderToStaticMarkup(
        <AllergyAlert state={state} text={`text-${state}`} />,
      )
      expect(markup).toContain(`role="${role}"`)
      expect(markup).toContain(`text-${state}`)
    }
    const failed = renderToStaticMarkup(
      <AllergyAlert
        state="failed"
        text="تعذر التحميل"
        retryLabel="إعادة"
        onRetry={() => {}}
      />,
    )
    expect(failed).toContain('role="alert"')
    expect(failed).toContain(">إعادة</button>")
  })

  it("does not make an unanswered question look like no allergies", () => {
    const look = (state: "none" | "unknown") =>
      renderToStaticMarkup(<AllergyAlert state={state} text="x" />)
    expect(look("unknown")).not.toBe(look("none"))
    expect(look("unknown")).toContain("bg-warn-soft")
  })
})

describe("Tag and states", () => {
  it("render their words, never colour alone", () => {
    expect(renderToStaticMarkup(<Tag tone="waiting">ينتظر</Tag>)).toContain(
      "ينتظر",
    )
    expect(
      renderToStaticMarkup(<EmptyState title="لا مواعيد" detail="احجز" />),
    ).toContain("احجز")
    expect(
      renderToStaticMarkup(
        <ErrorState title="تعذر" retryLabel="إعادة" onRetry={() => {}} />,
      ),
    ).toContain('role="alert"')
    const loading = renderToStaticMarkup(<Loading label="جارٍ" rows={2} />)
    expect(loading).toContain('role="status"')
    expect(loading.match(/aria-hidden="true"/g)).toHaveLength(2)
  })
})

describe("Timeline", () => {
  const item = (id: string, date: string): TimelineItem => ({
    id,
    date,
    icon: "visit",
    title: `title-${id}`,
    kind: "زيارة",
    detail: `detail-${id}`,
  })

  it("groups neighbouring items by date and keeps their order", () => {
    const groups = groupByDate([
      item("1", "اليوم"),
      item("2", "اليوم"),
      item("3", "أمس"),
    ])
    expect(groups.map((group) => group.items.map((entry) => entry.id))).toEqual(
      [["1", "2"], ["3"]],
    )
  })

  it("starts with every row closed", () => {
    const markup = renderToStaticMarkup(
      <Timeline label="السجل" items={[item("1", "اليوم")]} />,
    )
    expect(markup).toContain('aria-expanded="false"')
    expect(markup).toContain("title-1")
    expect(markup).not.toContain("detail-1")
  })
})
