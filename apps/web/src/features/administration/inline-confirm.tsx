import { Button } from "@clinic-os/ui/controls"
import { useState } from "react"
import { ReviewGuard } from "../../lib/review-guard.tsx"

export type InlineConfirmProps = {
  readonly message: string
  readonly confirmLabel: string
  readonly cancelLabel: string
  readonly busy: boolean
  readonly onConfirm: () => void
  readonly onCancel: () => void
}

// A second step shown beside the thing it changes. Focus starts on the button
// that changes nothing, and goes back where it came from on cancel.
export function InlineConfirm({
  message,
  confirmLabel,
  cancelLabel,
  busy,
  onConfirm,
  onCancel,
}: InlineConfirmProps) {
  const [opener] = useState(() =>
    typeof document === "undefined" ? null : document.activeElement,
  )
  return (
    <div
      role="alertdialog"
      aria-label={message}
      className="flex w-full flex-wrap items-center gap-3 rounded-lg border border-warn bg-warn-soft p-3"
    >
      <p className="w-full font-semibold">{message}</p>
      <ReviewGuard className="contents">
        <Button variant="danger" disabled={busy} onClick={onConfirm}>
          {confirmLabel}
        </Button>
        <Button
          variant="secondary"
          autoFocus
          onClick={() => {
            onCancel()
            if (opener instanceof HTMLElement && opener.isConnected)
              opener.focus()
          }}
        >
          {cancelLabel}
        </Button>
      </ReviewGuard>
    </div>
  )
}
