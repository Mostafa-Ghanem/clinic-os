import { type ReactNode, useId } from "react"
import { cx } from "./controls.tsx"

export interface ChoiceOption {
  readonly value: string
  readonly label: ReactNode
  readonly disabled?: boolean | undefined
}

export interface ChoiceProps {
  readonly legend: string
  readonly hideLegend?: boolean | undefined
  readonly options: readonly ChoiceOption[]
  readonly value: string
  readonly onChange: (value: string) => void
  readonly disabled?: boolean | undefined
  readonly error?: string | undefined
}

// A short list of answers as buttons. They are radio inputs underneath, so the
// arrow keys and screen readers work as they do in any form.
export function Choice({
  legend,
  hideLegend = false,
  options,
  value,
  onChange,
  disabled,
  error,
}: ChoiceProps) {
  const id = useId()
  const errorId = `${id}-error`
  const hasError = error !== undefined && error.length > 0
  return (
    <fieldset
      disabled={disabled}
      aria-describedby={hasError ? errorId : undefined}
      className="m-0 min-w-0 border-0 p-0 text-start"
    >
      <legend
        className={
          hideLegend
            ? "sr-only"
            : "mb-1 text-[0.9375rem] font-semibold text-ink"
        }
      >
        {legend}
      </legend>
      <div className="flex flex-wrap gap-2">
        {options.map((option) => (
          <label key={option.value} className="relative">
            <input
              type="radio"
              name={id}
              value={option.value}
              checked={option.value === value}
              disabled={option.disabled}
              onChange={() => onChange(option.value)}
              className="peer absolute inset-0 size-full cursor-pointer opacity-0 disabled:cursor-not-allowed"
            />
            <span
              className={cx(
                "flex min-h-11 items-center rounded-lg border border-field bg-surface px-4 font-semibold text-ink",
                "peer-checked:border-pri peer-checked:bg-pri-soft peer-checked:inset-ring peer-checked:inset-ring-pri",
                "peer-focus-visible:outline-3 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-pri",
                "peer-disabled:opacity-50",
              )}
            >
              {option.label}
            </span>
          </label>
        ))}
      </div>
      {hasError ? (
        <p id={errorId} role="alert" className="mt-1 text-sm text-danger">
          {error}
        </p>
      ) : null}
    </fieldset>
  )
}
