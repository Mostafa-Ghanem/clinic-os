import type { ReactNode } from "react"
import { Button } from "./controls.tsx"

export interface EmptyStateProps {
  readonly title: string
  readonly detail?: string | undefined
  // The one thing the reader can do next.
  readonly action?: ReactNode
}

export function EmptyState({ title, detail, action }: EmptyStateProps) {
  return (
    <div className="px-5 py-9 text-center text-muted">
      <p className="text-lg font-semibold text-ink">{title}</p>
      {detail === undefined ? null : <p className="mt-1">{detail}</p>}
      {action === undefined ? null : <div className="mt-4">{action}</div>}
    </div>
  )
}

export interface ErrorStateProps {
  readonly title: string
  readonly detail?: string | undefined
  readonly retryLabel: string
  readonly onRetry: () => void
}

export function ErrorState({
  title,
  detail,
  retryLabel,
  onRetry,
}: ErrorStateProps) {
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-danger-soft px-4 py-3 text-start text-danger"
    >
      <div>
        <p className="font-semibold">{title}</p>
        {detail === undefined ? null : <p>{detail}</p>}
      </div>
      <Button variant="secondary" onClick={onRetry}>
        {retryLabel}
      </Button>
    </div>
  )
}

export interface LoadingProps {
  readonly label: string
  readonly rows?: number | undefined
}

export function Loading({ label, rows = 3 }: LoadingProps) {
  return (
    <div role="status" className="space-y-3 py-2 text-start text-muted">
      <p>{label}</p>
      {Array.from({ length: rows }, (_, row) => `row-${row}`).map((key) => (
        <div
          key={key}
          aria-hidden="true"
          className="h-11 rounded-lg bg-sunken motion-safe:animate-pulse"
        />
      ))}
    </div>
  )
}
