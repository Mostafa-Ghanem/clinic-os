import type { ReactNode } from "react"
import { Button, cx } from "./controls.tsx"
import { Icon } from "./icons.tsx"

export type TagTone =
  "quiet" | "waiting" | "urgent" | "good" | "danger" | "brand" | "later"

const TONES: Readonly<Record<TagTone, string>> = {
  quiet: "bg-sunken text-ink",
  waiting: "bg-warn-soft text-warn",
  urgent: "border-2 border-warn bg-warn-soft text-warn",
  good: "bg-ok-soft text-ok",
  danger: "bg-danger-soft text-danger",
  brand: "bg-pri-soft text-ink",
  later: "border border-dashed border-field text-muted",
}

export interface TagProps {
  readonly tone?: TagTone | undefined
  readonly children: ReactNode
}

export function Tag({ tone = "quiet", children }: TagProps) {
  return (
    <span
      className={cx(
        "inline-flex items-center gap-1.5 rounded-md px-2.5 py-0.5 text-sm font-semibold",
        TONES[tone],
      )}
    >
      {children}
    </span>
  )
}

export interface AllergyItem {
  readonly id: string
  readonly name: string
  readonly severity: string
}

// Every state says something. A blank space could be read as "no allergies".
export type AllergyAlertProps =
  | {
      readonly state: "recorded"
      readonly title: string
      readonly items: readonly AllergyItem[]
    }
  | {
      readonly state: "none" | "unknown" | "restricted" | "loading"
      readonly text: string
    }
  | {
      readonly state: "failed"
      readonly text: string
      readonly retryLabel: string
      readonly onRetry: () => void
    }

const ALERT_BASE =
  "flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg px-3.5 py-2 text-start text-base"

export function AllergyAlert(props: AllergyAlertProps) {
  if (props.state === "recorded") {
    return (
      <div
        role="alert"
        className={cx(
          ALERT_BASE,
          "bg-danger-solid font-semibold text-on-danger",
        )}
      >
        <Icon name="warning" />
        <p>{props.title}</p>
        <ul className="flex flex-wrap gap-x-4 gap-y-1">
          {props.items.map((item) => (
            <li key={item.id}>
              {item.name} ({item.severity})
            </li>
          ))}
        </ul>
      </div>
    )
  }
  if (props.state === "failed") {
    return (
      <div
        role="alert"
        className={cx(
          ALERT_BASE,
          "justify-between border border-danger bg-danger-soft text-danger",
        )}
      >
        <span>{props.text}</span>
        <Button variant="secondary" onClick={props.onRetry}>
          {props.retryLabel}
        </Button>
      </div>
    )
  }
  if (props.state === "unknown") {
    return (
      <div
        role="status"
        className={cx(ALERT_BASE, "bg-warn-soft font-semibold text-warn")}
      >
        <Icon name="warning" />
        <span className="flex-1">{props.text}</span>
      </div>
    )
  }
  return (
    <div
      role={props.state === "restricted" ? "note" : "status"}
      className={cx(ALERT_BASE, "bg-sunken text-ink")}
    >
      {props.text}
    </div>
  )
}
