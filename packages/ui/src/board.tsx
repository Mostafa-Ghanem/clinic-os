import {
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react"
import { Button, cx } from "./controls.tsx"
import { Icon } from "./icons.tsx"
import type { OverlayDirection } from "./overlays.tsx"

export interface BoardColumn {
  readonly key: string
  readonly label: string
  // Shown when the column has no cards. Use EmptyState.
  readonly empty: ReactNode
}

export interface BoardItem {
  readonly id: string
  readonly column: string
  // The only column this card may move to now, or null when it is finished.
  // The caller owns the rule; the server stays the judge.
  readonly next: string | null
  // Spoken name, usually the patient.
  readonly name: string
  // Draws an amber edge, for a card that should not wait.
  readonly urgent?: boolean | undefined
  readonly content: ReactNode
}

export interface BoardLabels {
  // Keyboard help, read with every handle.
  readonly help: string
  readonly move: (name: string) => string
  readonly picked: (name: string, column: string) => string
  readonly dropped: string
}

export interface BoardProps {
  readonly label: string
  readonly columns: readonly BoardColumn[]
  readonly items: readonly BoardItem[]
  // Phones show one column at a time.
  readonly selected: string
  readonly onSelect: (column: string) => void
  // Called for a drop on any other column, including one that is not `next`,
  // so the caller can say why it refuses.
  readonly onMove: (id: string, to: string) => void
  readonly labels: BoardLabels
  readonly direction: OverlayDirection
}

type Held = { readonly id: string; readonly to: string | null }

export type HeldKey = "toggle" | "forward" | "back" | "cancel"

export function heldKey(
  key: string,
  direction: OverlayDirection,
): HeldKey | null {
  if (key === " " || key === "Enter") return "toggle"
  if (key === "Escape") return "cancel"
  if (key !== "ArrowLeft" && key !== "ArrowRight") return null
  return (key === "ArrowLeft") === (direction === "rtl") ? "forward" : "back"
}

const DRAG_START_PX = 6
const INTERACTIVE = "a,button,input,select,textarea"

function calm(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches
}

function columnAt(x: number, y: number): string | null {
  const target = document.elementFromPoint(x, y)?.closest("[data-board-drop]")
  return target instanceof HTMLElement
    ? (target.dataset.boardDrop ?? null)
    : null
}

// Cards move by dragging, by the handle from the keyboard, and by whatever
// action button the caller puts in the card. No action depends on dragging.
export function Board({
  label,
  columns,
  items,
  selected,
  onSelect,
  onMove,
  labels,
  direction,
}: BoardProps) {
  const root = useRef<HTMLElement>(null)
  const helpId = useId()
  const [held, setHeld] = useState<Held | null>(null)
  const [dragging, setDragging] = useState(false)
  const [message, setMessage] = useState("")
  const latest = useRef({ items, onMove })
  const rects = useRef(new Map<string, DOMRect>())
  const focused = useRef<string | null>(null)

  useLayoutEffect(() => {
    latest.current = { items, onMove }
  })

  // After a move the card is a new element in another column: slide it there,
  // and give the keyboard its place back.
  useLayoutEffect(() => {
    const board = root.current
    if (board === null) return
    const origin = board.getBoundingClientRect()
    const before = rects.current
    const after = new Map<string, DOMRect>()
    for (const card of board.querySelectorAll<HTMLElement>(
      "[data-board-card]",
    )) {
      const id = card.dataset.boardCard ?? ""
      const box = card.getBoundingClientRect()
      const rect = new DOMRect(
        box.x - origin.x,
        box.y - origin.y,
        box.width,
        box.height,
      )
      after.set(id, rect)
      const old = before.get(id)
      if (old === undefined || old.width === 0 || rect.width === 0) continue
      const [dx, dy] = [old.x - rect.x, old.y - rect.y]
      if ((dx !== 0 || dy !== 0) && !calm()) {
        card.animate(
          [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "none" }],
          { duration: 220, easing: "cubic-bezier(.2,.7,.2,1)" },
        )
      }
    }
    rects.current = after
    const lost =
      focused.current !== null && document.activeElement === document.body
    if (lost && items.some((item) => item.id === focused.current)) {
      const card = `[data-board-card="${CSS.escape(focused.current ?? "")}"]`
      const place = [
        ...board.querySelectorAll<HTMLElement>(
          `${card} button, ${card} a, [data-board-tab][aria-pressed="true"]`,
        ),
      ].filter((element) => element.offsetParent !== null)
      // On a phone the card may now be in a hidden column; its tab is first.
      const inCard = place.find((element) => element.closest(card) !== null)
      ;(inCard ?? place[0])?.focus({ preventScroll: true })
    }
  }, [items])

  useEffect(() => {
    const board = root.current
    if (board === null) return
    let drag: {
      readonly item: BoardItem
      readonly card: HTMLElement
      readonly pointer: number
      readonly x: number
      readonly y: number
      ghost: HTMLElement | null
    } | null = null

    function stop() {
      drag?.ghost?.remove()
      drag?.card.classList.remove("opacity-35")
      drag = null
      setDragging(false)
      setHeld(null)
    }
    function down(event: PointerEvent) {
      const target = event.target
      if (!(target instanceof Element) || event.button !== 0) return
      const card = target.closest<HTMLElement>("[data-board-card]")
      const handle = target.closest("[data-board-handle]")
      if (card === null) return
      if (handle === null && target.closest(INTERACTIVE) !== null) return
      // A finger on the card scrolls the page; only the handle drags.
      if (event.pointerType !== "mouse" && handle === null) return
      const item = latest.current.items.find(
        (entry) => entry.id === card.dataset.boardCard,
      )
      if (item === undefined || item.next === null) return
      drag = {
        item,
        card,
        pointer: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        ghost: null,
      }
    }
    function move(event: PointerEvent) {
      if (drag === null || event.pointerId !== drag.pointer) return
      const [dx, dy] = [event.clientX - drag.x, event.clientY - drag.y]
      if (drag.ghost === null) {
        if (Math.hypot(dx, dy) < DRAG_START_PX) return
        const box = drag.card.getBoundingClientRect()
        const ghost = drag.card.cloneNode(true) as HTMLElement
        ghost.removeAttribute("data-board-card")
        ghost.setAttribute("aria-hidden", "true")
        ghost.inert = true
        ghost.classList.add("shadow-lift")
        Object.assign(ghost.style, {
          position: "fixed",
          zIndex: "60",
          margin: "0",
          pointerEvents: "none",
          left: `${box.left}px`,
          top: `${box.top}px`,
          width: `${box.width}px`,
        })
        document.body.append(ghost)
        drag.ghost = ghost
        drag.card.classList.add("opacity-35")
        setDragging(true)
      }
      const tilt = calm() ? "" : " rotate(1deg)"
      drag.ghost.style.transform = `translate(${dx}px, ${dy}px)${tilt}`
      setHeld({
        id: drag.item.id,
        to: columnAt(event.clientX, event.clientY),
      })
    }
    function up(event: PointerEvent) {
      if (drag === null || event.pointerId !== drag.pointer) return
      const { item, ghost } = drag
      const to = columnAt(event.clientX, event.clientY)
      stop()
      if (ghost === null || to === null || to === item.column) return
      // Moving the card before touchend makes the browser drop the next tap.
      setTimeout(() => latest.current.onMove(item.id, to), 30)
    }
    function touch(event: TouchEvent) {
      const target = event.target
      if (
        event.cancelable &&
        target instanceof Element &&
        target.closest("[data-board-handle]") !== null
      ) {
        event.preventDefault()
      }
    }
    board.addEventListener("pointerdown", down)
    board.addEventListener("touchstart", touch, { passive: false })
    board.addEventListener("touchmove", touch, { passive: false })
    window.addEventListener("pointermove", move)
    window.addEventListener("pointerup", up)
    window.addEventListener("pointercancel", stop)
    return () => {
      board.removeEventListener("pointerdown", down)
      board.removeEventListener("touchstart", touch)
      board.removeEventListener("touchmove", touch)
      window.removeEventListener("pointermove", move)
      window.removeEventListener("pointerup", up)
      window.removeEventListener("pointercancel", stop)
      drag?.ghost?.remove()
    }
  }, [])

  const labelOf = (key: string) =>
    columns.find((column) => column.key === key)?.label ?? key

  function pick(item: BoardItem, to: string) {
    setHeld({ id: item.id, to })
    setMessage(labels.picked(item.name, labelOf(to)))
  }

  function letGo() {
    setHeld(null)
    setMessage(labels.dropped)
  }

  // Space and Enter arrive as a click, which also serves screen readers.
  function onHandle(item: BoardItem) {
    if (item.next === null) return
    if (held?.id !== item.id || held.to === null) {
      pick(item, item.next)
      return
    }
    const to = held.to
    if (to === item.column) {
      letGo()
      return
    }
    setHeld(null)
    setMessage("")
    onMove(item.id, to)
  }

  function onHandleKey(
    event: KeyboardEvent<HTMLButtonElement>,
    item: BoardItem,
  ) {
    if (held?.id !== item.id || item.next === null) return
    const action = heldKey(event.key, direction)
    if (action === null || action === "toggle") return
    event.preventDefault()
    if (action === "cancel") letGo()
    else pick(item, action === "forward" ? item.next : item.column)
  }

  const heldItem = items.find((item) => item.id === held?.id)
  function dropClass(key: string): string {
    if (heldItem === undefined) return "border-transparent"
    if (key === heldItem.next) {
      return held?.to === key
        ? "border-pri bg-pri-soft"
        : "border-dashed border-pri bg-pri-soft"
    }
    return key === heldItem.column
      ? "border-transparent"
      : "border-transparent opacity-50"
  }

  return (
    <section
      ref={root}
      aria-label={label}
      className={dragging ? "select-none" : undefined}
      onFocus={(event) => {
        const card = event.target.closest<HTMLElement>("[data-board-card]")
        focused.current = card?.dataset.boardCard ?? null
      }}
    >
      <p id={helpId} className="sr-only">
        {labels.help}
      </p>
      <p role="status" aria-live="assertive" className="sr-only">
        {message}
      </p>
      <div className="sticky top-[3.75rem] z-10 mb-3 grid auto-cols-fr grid-flow-col gap-1 bg-page py-1.5 wide:hidden">
        {columns.map((column) => (
          <button
            key={column.key}
            type="button"
            data-board-tab=""
            data-board-drop={column.key}
            aria-pressed={selected === column.key}
            onClick={() => onSelect(column.key)}
            className={cx(
              "min-h-14 rounded-lg border-2 bg-surface px-0.5 py-1 text-sm leading-snug aria-pressed:bg-pri aria-pressed:text-on-pri",
              heldItem === undefined
                ? "border-line aria-pressed:border-pri"
                : dropClass(column.key),
            )}
          >
            <span className="block text-[1.0625rem] font-semibold">
              {items.filter((item) => item.column === column.key).length}
            </span>
            {column.label}
          </button>
        ))}
      </div>
      <div className="grid items-start gap-3 wide:auto-cols-fr wide:grid-flow-col">
        {columns.map((column) => {
          const cards = items.filter((item) => item.column === column.key)
          return (
            <section
              key={column.key}
              aria-label={column.label}
              data-board-drop={column.key}
              className={cx(
                "min-h-60 min-w-0 rounded-xl border-2 bg-sunken p-3 motion-safe:transition-colors wide:block wide:min-h-105",
                selected === column.key ? undefined : "hidden",
                dropClass(column.key),
              )}
            >
              <h2 className="hidden justify-between px-1 pb-2.5 text-[1.0625rem] wide:flex">
                <span>{column.label}</span>
                <span className="text-muted">{cards.length}</span>
              </h2>
              {cards.length === 0 ? (
                column.empty
              ) : (
                <ul className="space-y-2">
                  {cards.map((item) => {
                    const isHeld = held?.id === item.id
                    return (
                      <li
                        key={item.id}
                        data-board-card={item.id}
                        data-board-movable={item.next === null ? undefined : ""}
                        className={cx(
                          "group/card relative rounded-[0.625rem] border border-line bg-surface p-3",
                          item.urgent ? "border-s-6 border-s-warn" : undefined,
                          item.next === null ? undefined : "wide:cursor-grab",
                          isHeld && !dragging
                            ? "outline-3 outline-offset-2 outline-pri"
                            : undefined,
                        )}
                      >
                        {item.next === null ? null : (
                          <Button
                            variant="ghost"
                            size="icon"
                            data-board-handle=""
                            aria-label={labels.move(item.name)}
                            aria-describedby={helpId}
                            aria-pressed={isHeld}
                            onClick={() => onHandle(item)}
                            onKeyDown={(event) => onHandleKey(event, item)}
                            onBlur={() => {
                              if (isHeld && !dragging) setHeld(null)
                            }}
                            // A phone shows one column, so there is nowhere to drag to.
                            className="absolute end-12 top-1 cursor-grab touch-none text-muted max-wide:hidden"
                          >
                            <Icon name="drag" />
                          </Button>
                        )}
                        {item.content}
                      </li>
                    )
                  })}
                </ul>
              )}
            </section>
          )
        })}
      </div>
    </section>
  )
}

export interface BoardCardProps {
  // A link or button that opens the patient.
  readonly title: ReactNode
  // Time, service and doctor on one line.
  readonly facts: ReactNode
  readonly tags?: ReactNode
  readonly note?: ReactNode
  // Rare and dangerous actions, such as cancelling. Use Menu.
  readonly menu?: ReactNode
  // The one next step.
  readonly action?: ReactNode
}

// The inside of a card. The heading leaves room for the Board's handle.
export function BoardCard({
  title,
  facts,
  tags,
  note,
  menu,
  action,
}: BoardCardProps) {
  return (
    <div className="text-start">
      <div className="flex items-start gap-1">
        <div className="min-w-0 flex-1">
          {/* Only the name shares its line with the handle. */}
          <div className="font-semibold wide:group-data-board-movable/card:pe-12">
            {title}
          </div>
          <div className="text-sm text-muted">{facts}</div>
        </div>
        {menu === undefined ? null : <div className="-m-2">{menu}</div>}
      </div>
      {tags === undefined ? null : (
        <div className="mt-1.5 flex flex-wrap gap-1.5">{tags}</div>
      )}
      {note === undefined ? null : (
        <p className="mt-1.5 text-sm text-muted">{note}</p>
      )}
      {action === undefined ? null : (
        <div className="mt-2.5 grid">{action}</div>
      )}
    </div>
  )
}
