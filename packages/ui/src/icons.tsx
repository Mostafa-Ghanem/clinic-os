const PATHS = {
  day: "M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17M12 7.5V12l3 2",
  patient:
    "M12 4.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7M5 20c.8-3.8 3.5-5.5 7-5.5s6.2 1.7 7 5.5",
  board: "M4 5h4v14H4zM10 5h4v9h-4zM16 5h4v6h-4z",
  calendar: "M4 6.5h16v13H4zM4 10.5h16M8 4v4M16 4v4",
  waiting:
    "M7 4h10M7 20h10M8 4c0 4 8 4.5 8 8s-8 4-8 8M16 4c0 4-8 4.5-8 8s8 4 8 8",
  money: "M3.5 6h17v12h-17zM12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5",
  cashbox: "M4 10h16v9H4zM7 10V5h10v5M9.5 14.5h5",
  chart: "M4 20h16M7 17v-5M12 17V6M17 17v-8",
  settings:
    "M4 7h9M17 7h3M4 17h3M11 17h9M15 5a2 2 0 1 0 0 4 2 2 0 0 0 0-4M9 15a2 2 0 1 0 0 4 2 2 0 0 0 0-4",
  sections: "M4 6h16M4 12h16M4 18h16",
  account:
    "M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17M12 7a2.7 2.7 0 1 0 0 5.4A2.7 2.7 0 0 0 12 7M6.8 18.3c.9-2.3 2.8-3.4 5.2-3.4s4.3 1.1 5.2 3.4",
  search: "M11 5a6 6 0 1 0 0 12 6 6 0 0 0 0-12M20 20l-4.5-4.5",
  theme:
    "M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17M12 3.5v17M15 5v14M18 7.5v9",
  visit:
    "M6 4v5a4 4 0 0 0 8 0V4M10 13v2a4.5 4.5 0 0 0 9 0v-2M19 9a2 2 0 1 0 0 4 2 2 0 0 0 0-4",
  test: "M9 4h6M10 4v6l-5 8.5a1.2 1.2 0 0 0 1 2h12a1.2 1.2 0 0 0 1-2L14 10V4M7.5 15h9",
  prescription: "M6.5 9h11a3.5 3.5 0 0 1 0 7h-11a3.5 3.5 0 0 1 0-7M12 9v7",
  file: "M6 3.5h8l4 4v13H6zM14 3.5v4h4M9 12h6M9 16h6",
  warning: "M12 4 2.8 19.5h18.4zM12 10v4.5M12 17v.1",
  check: "m5 12.5 4.5 4.5L19 7.5",
  close: "M6 6l12 12M18 6 6 18",
  down: "m7 10 5 5 5-5",
  forward: "M5 12h14M13 6l6 6-6 6",
  more: "M12 6v.1M12 12v.1M12 18v.1",
  drag: "M9 7v.1M9 12v.1M9 17v.1M15 7v.1M15 12v.1M15 17v.1",
  plus: "M12 5v14M5 12h14",
} as const

export type IconName = keyof typeof PATHS

export interface IconProps {
  readonly name: IconName
  readonly className?: string | undefined
}

const DOTS: ReadonlySet<IconName> = new Set(["more", "drag"])
const DIRECTIONAL: ReadonlySet<IconName> = new Set(["forward"])

// Decorative only: the control or text beside an icon carries its name.
export function Icon({ name, className = "" }: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth={DOTS.has(name) ? 2.8 : 1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`size-5 flex-none ${DIRECTIONAL.has(name) ? "rtl:-scale-x-100" : ""} ${className}`}
    >
      <path d={PATHS[name]} />
    </svg>
  )
}
