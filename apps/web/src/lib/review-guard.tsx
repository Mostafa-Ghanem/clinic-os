import { type ReactNode, useState } from "react"

export const ARM_MS = 500

export function tooSoon(
  openedAt: number,
  pressedAt: number,
  clicks: number,
): boolean {
  return clicks > 1 || pressedAt - openedAt < ARM_MS
}

// Wraps the buttons of a confirmation. A double click on the control that
// opened it, or a second Enter, cannot press any of them.
export function ReviewGuard({
  children,
  className,
}: {
  readonly children: ReactNode
  readonly className?: string | undefined
}) {
  const [openedAt] = useState(() => performance.now())
  return (
    <div
      className={className}
      onClickCapture={(event) => {
        if (!tooSoon(openedAt, performance.now(), event.detail)) return
        event.preventDefault()
        event.stopPropagation()
      }}
    >
      {children}
    </div>
  )
}
