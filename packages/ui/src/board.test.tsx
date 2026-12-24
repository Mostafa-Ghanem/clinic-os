import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { Board, BoardCard, heldKey } from "./board.tsx"

describe("Board", () => {
  const markup = renderToStaticMarkup(
    <Board
      label="مواعيد اليوم"
      direction="rtl"
      selected="booked"
      onSelect={() => {}}
      onMove={() => {}}
      labels={{
        help: "مساعدة",
        move: (name) => `نقل ${name}`,
        picked: (name, column) => `${name} ${column}`,
        dropped: "تُرك",
      }}
      columns={[
        { key: "booked", label: "محجوز", empty: "فارغ" },
        { key: "done", label: "انتهى", empty: "لا أحد" },
      ]}
      items={[
        {
          id: "1",
          column: "booked",
          next: "done",
          name: "منى",
          content: <BoardCard title="منى" facts="10:00" action="وصلت" />,
        },
        {
          id: "2",
          column: "booked",
          next: null,
          name: "سارة",
          content: <BoardCard title="سارة" facts="11:00" />,
        },
      ]}
    />,
  )

  it("gives a keyboard handle only to cards that can move", () => {
    expect(markup).toContain('aria-label="نقل منى"')
    expect(markup).not.toContain('aria-label="نقل سارة"')
    expect(markup).toContain('aria-live="assertive"')
  })

  it("counts each column and fills the empty one with words", () => {
    expect(markup).toContain("لا أحد")
    expect(markup).not.toContain("فارغ")
    expect(markup.match(/aria-pressed="true"/g)).toHaveLength(1)
  })

  it("follows the reading direction with the arrow keys", () => {
    expect(heldKey("ArrowLeft", "rtl")).toBe("forward")
    expect(heldKey("ArrowLeft", "ltr")).toBe("back")
    expect(heldKey("ArrowRight", "ltr")).toBe("forward")
    expect(heldKey(" ", "rtl")).toBe("toggle")
    expect(heldKey("Escape", "rtl")).toBe("cancel")
    expect(heldKey("a", "rtl")).toBeNull()
  })
})
