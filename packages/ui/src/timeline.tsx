import { type ReactNode, useId, useState } from "react"
import { cx } from "./controls.tsx"
import { Icon, type IconName } from "./icons.tsx"

export interface TimelineItem {
  readonly id: string
  readonly icon: IconName
  readonly title: string
  readonly kind: string
  // Items that share a date label sit under one heading.
  readonly date: string
  readonly detail: ReactNode
}

export interface TimelineProps {
  readonly label: string
  readonly items: readonly TimelineItem[]
}

export function groupByDate(
  items: readonly TimelineItem[],
): readonly { readonly date: string; readonly items: TimelineItem[] }[] {
  const groups: { date: string; items: TimelineItem[] }[] = []
  for (const item of items) {
    const last = groups.at(-1)
    if (last?.date === item.date) last.items.push(item)
    else groups.push({ date: item.date, items: [item] })
  }
  return groups
}

// One history, newest first. A row opens in place, never in a new window.
export function Timeline({ label, items }: TimelineProps) {
  const baseId = useId()
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set())
  function toggle(id: string) {
    const next = new Set(open)
    if (!next.delete(id)) next.add(id)
    setOpen(next)
  }
  return (
    <section
      aria-label={label}
      className="relative text-start before:absolute before:inset-y-3 before:start-[1.1875rem] before:border-s-2 before:border-line"
    >
      {groupByDate(items).map((group) => (
        <div key={group.items[0]?.id} className="mb-4">
          <h3 className="ps-14 text-[0.9375rem] text-muted">{group.date}</h3>
          <ul>
            {group.items.map((item) => {
              const expanded = open.has(item.id)
              const panel = `${baseId}-${item.id}`
              return (
                <li key={item.id} className="relative ps-12">
                  <span className="absolute start-0 top-1.5 grid size-10 place-items-center rounded-full border border-line bg-surface text-muted">
                    <Icon name={item.icon} />
                  </span>
                  <button
                    type="button"
                    aria-expanded={expanded}
                    aria-controls={expanded ? panel : undefined}
                    onClick={() => toggle(item.id)}
                    className="flex min-h-13 w-full items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-start hover:bg-surface"
                  >
                    <span className="min-w-0">
                      <span className="block font-semibold">{item.title}</span>
                      <span className="block text-sm text-muted">
                        {item.kind}
                      </span>
                    </span>
                    <Icon
                      name="down"
                      className={cx(
                        "motion-safe:transition-transform",
                        expanded ? "rotate-180" : undefined,
                      )}
                    />
                  </button>
                  {expanded ? (
                    <div
                      id={panel}
                      className="mx-2.5 mb-3 rounded-lg border border-line bg-surface px-4 py-3"
                    >
                      {item.detail}
                    </div>
                  ) : null}
                </li>
              )
            })}
          </ul>
        </div>
      ))}
    </section>
  )
}
