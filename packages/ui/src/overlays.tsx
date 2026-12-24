import {
  DropdownMenu,
  Dialog as RadixDialog,
  Toast as RadixToast,
} from "radix-ui"
import { type ReactElement, type ReactNode, useEffect, useRef } from "react"
import { Button, cx } from "./controls.tsx"

export type OverlayDirection = "rtl" | "ltr"

export interface DialogProps {
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly title: string
  readonly description: string
  // Leave out when something else opens the dialog, such as a dropped card.
  readonly trigger?: ReactElement | undefined
  readonly closeLabel: string
  readonly children: ReactNode
  // For a destructive choice: focus starts on the button that changes nothing.
  readonly focusClose?: boolean | undefined
}

export interface ToastAction {
  readonly label: string
  readonly onAction: () => void
}

export interface ToastProps {
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly title: string
  readonly description?: string | undefined
  readonly closeLabel: string
  readonly viewportLabel: string
  readonly direction: OverlayDirection
  // For example "undo". It must also be reachable some other way, because a
  // toast leaves on its own.
  readonly action?: ToastAction | undefined
  readonly durationMs?: number | undefined
}

export interface MenuItem {
  readonly key: string
  readonly label: string
  readonly onSelect: () => void
  readonly danger?: boolean | undefined
  readonly disabled?: boolean | undefined
}

export interface MenuProps {
  readonly trigger: ReactElement
  readonly heading?: ReactNode
  readonly items: readonly MenuItem[]
  readonly direction: OverlayDirection
}

// Long enough for the second click of a double click.
export const SHIELD_MS = 500

// Takes the clicks that follow a closing dialog, so none lands on what was
// behind it.
export function shieldClicks(page: Document = document) {
  const shield = page.createElement("div")
  shield.setAttribute("data-click-shield", "")
  shield.setAttribute("aria-hidden", "true")
  shield.style.cssText =
    "position:fixed;inset:0;z-index:2147483647;pointer-events:auto"
  page.body.append(shield)
  setTimeout(() => shield.remove(), SHIELD_MS)
}

export function Dialog({
  open,
  onOpenChange,
  title,
  description,
  trigger,
  closeLabel,
  children,
  focusClose = false,
}: DialogProps) {
  const closeButton = useRef<HTMLButtonElement>(null)
  // Runs when the dialog closes, or leaves the screen while open.
  useEffect(() => {
    if (!open) return
    return () => shieldClicks()
  }, [open])
  return (
    <RadixDialog.Root open={open} onOpenChange={onOpenChange}>
      {trigger === undefined ? null : (
        <RadixDialog.Trigger asChild>{trigger}</RadixDialog.Trigger>
      )}
      <RadixDialog.Portal>
        <RadixDialog.Overlay className="fixed inset-0 z-40 bg-black/50" />
        <RadixDialog.Content
          // Radix picks the first control, and a menu that is still closing can
          // take an autofocus back, so the safe button is focused here.
          onOpenAutoFocus={(event) => {
            if (!focusClose) return
            event.preventDefault()
            closeButton.current?.focus()
          }}
          className="fixed inset-0 z-50 m-auto h-fit max-h-[calc(100dvh-1.5rem)] w-[min(35rem,calc(100vw-1.5rem))] overflow-y-auto rounded-xl bg-surface px-6 py-5 text-start text-ink shadow-lift focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-pri"
        >
          <RadixDialog.Title className="text-start text-xl font-semibold">
            {title}
          </RadixDialog.Title>
          <RadixDialog.Description className="mt-1 text-start text-muted">
            {description}
          </RadixDialog.Description>
          <div className="mt-4 text-start">{children}</div>
          <div className="mt-5 flex justify-end border-t border-line pt-4">
            <RadixDialog.Close asChild>
              <Button ref={closeButton} variant="secondary">
                {closeLabel}
              </Button>
            </RadixDialog.Close>
          </div>
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  )
}

const TOAST_BUTTON =
  "inline-flex min-h-11 flex-none items-center rounded-lg border border-current px-3.5 font-semibold focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-current"

export function Toast({
  open,
  onOpenChange,
  title,
  description,
  closeLabel,
  viewportLabel,
  direction,
  action,
  durationMs = 5000,
}: ToastProps) {
  return (
    <RadixToast.Provider
      duration={durationMs}
      label={viewportLabel}
      swipeDirection={direction === "rtl" ? "left" : "right"}
    >
      <RadixToast.Root
        open={open}
        onOpenChange={onOpenChange}
        dir={direction}
        className="flex items-center justify-between gap-3 rounded-xl bg-ink py-2 ps-4 pe-2.5 text-start text-page shadow-lift focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-pri"
      >
        <div>
          <RadixToast.Title className="font-semibold">{title}</RadixToast.Title>
          {description !== undefined && description.length > 0 ? (
            <RadixToast.Description className="text-sm">
              {description}
            </RadixToast.Description>
          ) : null}
        </div>
        <div className="flex gap-2">
          {action === undefined ? null : (
            <RadixToast.Action
              altText={action.label}
              className={TOAST_BUTTON}
              onClick={action.onAction}
            >
              {action.label}
            </RadixToast.Action>
          )}
          <RadixToast.Close
            className={cx(
              TOAST_BUTTON,
              action === undefined ? undefined : "border-transparent",
            )}
          >
            {closeLabel}
          </RadixToast.Close>
        </div>
      </RadixToast.Root>
      <RadixToast.Viewport
        dir={direction}
        label={viewportLabel}
        className="fixed end-4 bottom-20 z-50 flex w-[calc(100vw-2rem)] max-w-md flex-col gap-2 wide:bottom-4"
      />
    </RadixToast.Provider>
  )
}

export function Menu({ trigger, heading, items, direction }: MenuProps) {
  return (
    <DropdownMenu.Root dir={direction}>
      <DropdownMenu.Trigger asChild>{trigger}</DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          sideOffset={6}
          collisionPadding={12}
          className="z-50 max-w-80 min-w-56 rounded-xl border border-field bg-surface p-1.5 text-start text-ink shadow-lift"
        >
          {heading === undefined ? null : (
            <DropdownMenu.Label className="mb-1.5 border-b border-line px-3 pt-1.5 pb-2.5">
              {heading}
            </DropdownMenu.Label>
          )}
          {items.map((item) => (
            <DropdownMenu.Item
              key={item.key}
              disabled={item.disabled === true}
              onSelect={item.onSelect}
              className={cx(
                "flex min-h-11 cursor-pointer items-center rounded-lg px-3 py-2 font-semibold data-disabled:cursor-default data-disabled:text-muted data-highlighted:bg-pri-soft data-highlighted:outline-2 data-highlighted:-outline-offset-2 data-highlighted:outline-pri",
                item.danger === true
                  ? "text-danger data-highlighted:text-ink"
                  : undefined,
              )}
            >
              {item.label}
            </DropdownMenu.Item>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}
