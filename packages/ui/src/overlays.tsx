import { Dialog as RadixDialog, Toast as RadixToast } from "radix-ui"
import type { ReactElement, ReactNode } from "react"
import { Button } from "./controls.tsx"

export type OverlayDirection = "rtl" | "ltr"

export interface DialogProps {
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly title: string
  readonly description: string
  readonly trigger: ReactElement
  readonly closeLabel: string
  readonly children: ReactNode
}

export interface ToastProps {
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly title: string
  readonly description?: string | undefined
  readonly closeLabel: string
  readonly viewportLabel: string
  readonly direction: OverlayDirection
}

export function Dialog({
  open,
  onOpenChange,
  title,
  description,
  trigger,
  closeLabel,
  children,
}: DialogProps) {
  return (
    <RadixDialog.Root open={open} onOpenChange={onOpenChange}>
      <RadixDialog.Trigger asChild>{trigger}</RadixDialog.Trigger>
      <RadixDialog.Portal>
        <RadixDialog.Overlay className="fixed inset-0 z-40 bg-slate-900/50" />
        <RadixDialog.Content className="fixed inset-x-4 top-1/2 z-50 mx-auto max-w-md -translate-y-1/2 rounded-lg border border-slate-200 bg-white ps-6 pe-6 py-6 text-start shadow-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-700">
          <RadixDialog.Title className="text-start text-lg font-semibold text-slate-900">
            {title}
          </RadixDialog.Title>
          <RadixDialog.Description className="mt-1 text-start text-sm text-slate-600">
            {description}
          </RadixDialog.Description>
          <div className="mt-4 text-start">{children}</div>
          <div className="mt-6 flex justify-end">
            <RadixDialog.Close asChild>
              <Button variant="secondary">{closeLabel}</Button>
            </RadixDialog.Close>
          </div>
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  )
}

export function Toast({
  open,
  onOpenChange,
  title,
  description,
  closeLabel,
  viewportLabel,
  direction,
}: ToastProps) {
  return (
    <RadixToast.Provider
      duration={5000}
      label={viewportLabel}
      swipeDirection={direction === "rtl" ? "left" : "right"}
    >
      <RadixToast.Root
        open={open}
        onOpenChange={onOpenChange}
        dir={direction}
        className="flex items-start justify-between gap-3 rounded-md border border-slate-200 bg-white ps-4 pe-4 py-3 text-start shadow-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-700"
      >
        <div className="space-y-1">
          <RadixToast.Title className="text-sm font-semibold text-slate-900">
            {title}
          </RadixToast.Title>
          {description !== undefined && description.length > 0 ? (
            <RadixToast.Description className="text-sm text-slate-600">
              {description}
            </RadixToast.Description>
          ) : null}
        </div>
        <RadixToast.Close asChild>
          <Button variant="secondary">{closeLabel}</Button>
        </RadixToast.Close>
      </RadixToast.Root>
      <RadixToast.Viewport
        dir={direction}
        label={viewportLabel}
        className="fixed bottom-4 end-4 z-50 flex w-full max-w-sm flex-col gap-2"
      />
    </RadixToast.Provider>
  )
}
