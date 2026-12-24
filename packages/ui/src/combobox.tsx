import { type KeyboardEvent, type Ref, useId, useState } from "react"
import { cx, FIELD_CLASS, LABEL_CLASS } from "./controls.tsx"

export interface ComboboxOption {
  readonly id: string
  readonly label: string
  readonly detail?: string | undefined
  // Neighbouring options with the same group sit under one heading.
  readonly group?: string | undefined
  readonly disabled?: boolean | undefined
}

export interface ComboboxProps {
  readonly label: string
  readonly hideLabel?: boolean | undefined
  readonly placeholder?: string | undefined
  readonly query: string
  readonly onQueryChange: (query: string) => void
  // Already filtered by the caller, who also owns the request behind them.
  readonly options: readonly ComboboxOption[]
  readonly onPick: (id: string) => void
  readonly emptyLabel: string
  // Set while results load, so an empty list is never read as "no match".
  readonly busyLabel?: string | undefined
  // The search dialog keeps its list on screen.
  readonly alwaysOpen?: boolean | undefined
  readonly inputRef?: Ref<HTMLInputElement> | undefined
}

export function nextOption(
  options: readonly ComboboxOption[],
  current: number,
  step: 1 | -1,
): number {
  for (let tried = 1; tried <= options.length; tried += 1) {
    const index =
      (current + step * tried + options.length * tried) % options.length
    if (options[index]?.disabled !== true) return index
  }
  return -1
}

export function Combobox({
  label,
  hideLabel = false,
  placeholder,
  query,
  onQueryChange,
  options,
  onPick,
  emptyLabel,
  busyLabel,
  alwaysOpen = false,
  inputRef,
}: ComboboxProps) {
  const id = useId()
  const [opened, setOpened] = useState(false)
  const [picked, setPicked] = useState(0)
  const open = alwaysOpen || opened
  const active =
    options[picked]?.disabled === false ||
    options[picked]?.disabled === undefined
      ? picked
      : nextOption(options, -1, 1)
  const current = options[active]

  function pick(option: ComboboxOption | undefined) {
    if (option === undefined || option.disabled === true) return
    setOpened(false)
    setPicked(0)
    onPick(option.id)
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault()
      if (!open) setOpened(true)
      else
        setPicked(
          nextOption(options, active, event.key === "ArrowDown" ? 1 : -1),
        )
    } else if (event.key === "Enter" && open) {
      event.preventDefault()
      if (busyLabel === undefined) pick(current)
    } else if (event.key === "Escape" && opened) {
      event.preventDefault()
      event.stopPropagation()
      setOpened(false)
    }
  }

  return (
    <div className="relative text-start">
      <label htmlFor={id} className={hideLabel ? "sr-only" : LABEL_CLASS}>
        {label}
      </label>
      <input
        ref={inputRef}
        id={id}
        role="combobox"
        type="text"
        autoComplete="off"
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={`${id}-list`}
        aria-activedescendant={
          open && current !== undefined ? `${id}-${current.id}` : undefined
        }
        placeholder={placeholder}
        value={query}
        onChange={(event) => {
          setOpened(true)
          setPicked(0)
          onQueryChange(event.target.value)
        }}
        onClick={() => setOpened(true)}
        onBlur={() => setOpened(false)}
        onKeyDown={onKeyDown}
        className={cx(FIELD_CLASS, "border-field")}
      />
      <div
        id={`${id}-list`}
        role="listbox"
        aria-label={label}
        hidden={!open || options.length === 0}
        className={
          alwaysOpen
            ? "mt-2 max-h-[56vh] overflow-y-auto"
            : "absolute inset-x-0 z-30 mt-1 max-h-72 overflow-y-auto rounded-lg border border-field bg-surface p-1 shadow-lift"
        }
      >
        {options.map((option, index) => {
          const heading =
            option.group !== undefined &&
            option.group !== options[index - 1]?.group
          return (
            <div key={option.id} role="presentation">
              {heading ? (
                <p
                  aria-hidden="true"
                  className="px-3 pt-2.5 pb-1 text-sm font-semibold text-muted"
                >
                  {option.group}
                </p>
              ) : null}
              <button
                type="button"
                role="option"
                tabIndex={-1}
                id={`${id}-${option.id}`}
                aria-selected={index === active}
                aria-disabled={option.disabled === true ? true : undefined}
                // Keeps the field focused, so its blur does not close the list
                // before the click lands.
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => pick(option)}
                className={cx(
                  "flex min-h-11 w-full flex-wrap items-center gap-x-3 rounded-md px-3 py-2 text-start",
                  option.disabled === true
                    ? "text-muted"
                    : "cursor-pointer hover:bg-pri-soft aria-selected:bg-pri-soft",
                )}
              >
                <span className="font-semibold">{option.label}</span>
                {option.detail === undefined ? null : (
                  <span className="text-sm text-muted">
                    <bdi>{option.detail}</bdi>
                  </span>
                )}
              </button>
            </div>
          )
        })}
      </div>
      {open && options.length === 0 ? (
        <p
          role="status"
          className={cx(
            "px-3 py-2.5 text-muted",
            alwaysOpen
              ? undefined
              : "absolute inset-x-0 z-30 mt-1 rounded-lg border border-field bg-surface shadow-lift",
          )}
        >
          {busyLabel ?? emptyLabel}
        </p>
      ) : null}
    </div>
  )
}
