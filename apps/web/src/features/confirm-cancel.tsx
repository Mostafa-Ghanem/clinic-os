import { Button } from "@clinic-os/ui/controls"
import { Dialog } from "@clinic-os/ui/overlays"
import { useState } from "react"

export type ConfirmCancelProps = {
  readonly triggerLabel: string
  readonly title: string
  readonly description: string
  readonly confirmLabel: string
  readonly keepLabel: string
  readonly disabled: boolean
  readonly onConfirm: () => void
}

// A cancelled appointment cannot be restored, so cancelling takes two steps.
export function ConfirmCancel({
  triggerLabel,
  title,
  description,
  confirmLabel,
  keepLabel,
  disabled,
  onConfirm,
}: ConfirmCancelProps) {
  const [open, setOpen] = useState(false)
  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      title={title}
      description={description}
      closeLabel={keepLabel}
      focusClose
      trigger={
        <Button variant="secondary" disabled={disabled}>
          {triggerLabel}
        </Button>
      }
    >
      <Button
        variant="danger"
        disabled={disabled}
        onClick={() => {
          setOpen(false)
          onConfirm()
        }}
      >
        {confirmLabel}
      </Button>
    </Dialog>
  )
}
