import {
  type ChangeEventHandler,
  type ComponentPropsWithRef,
  useId,
} from "react"

export type ButtonVariant = "default" | "secondary" | "danger"

export interface ButtonProps extends ComponentPropsWithRef<"button"> {
  variant?: ButtonVariant | undefined
}

export interface InputProps extends ComponentPropsWithRef<"input"> {
  label: string
  error?: string | undefined
}

export interface SelectOption {
  readonly value: string
  readonly label: string
  readonly disabled?: boolean | undefined
}

export interface SelectProps
  extends Omit<
    ComponentPropsWithRef<"select">,
    "children" | "defaultValue" | "multiple" | "value" | "onChange"
  > {
  label: string
  options: readonly SelectOption[]
  value: string
  onChange: ChangeEventHandler<HTMLSelectElement>
  chooseLabel?: string | undefined
  error?: string | undefined
}

const FOCUS_RING =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-700"

const BUTTON_BASE = `inline-flex items-center justify-center rounded-md border ps-4 pe-4 py-2 text-sm font-medium ${FOCUS_RING} disabled:cursor-not-allowed disabled:opacity-50`

const BUTTON_VARIANTS: Readonly<Record<ButtonVariant, string>> = {
  default: "border-transparent bg-sky-700 text-white hover:bg-sky-800",
  secondary: "border-slate-300 bg-white text-slate-900 hover:bg-slate-50",
  danger: "border-transparent bg-red-700 text-white hover:bg-red-800",
}

const LABEL_BASE = "block text-start text-sm font-medium text-slate-900"

const FIELD_BASE = `block w-full rounded-md border bg-white ps-3 pe-3 py-2 text-start text-sm text-slate-900 ${FOCUS_RING} disabled:cursor-not-allowed disabled:bg-slate-100 disabled:opacity-60`

const FIELD_BORDER_NORMAL = "border-slate-300"
const FIELD_BORDER_ERROR = "border-red-600"
const ERROR_TEXT = "text-start text-sm text-red-700"

function joinClasses(...parts: ReadonlyArray<string | undefined>): string {
  return parts
    .filter((part): part is string => part !== undefined && part.length > 0)
    .join(" ")
}

export function Button({
  variant = "default",
  type = "button",
  className,
  disabled,
  ref,
  ...props
}: ButtonProps) {
  return (
    <button
      {...props}
      ref={ref}
      type={type}
      disabled={disabled}
      className={joinClasses(BUTTON_BASE, BUTTON_VARIANTS[variant], className)}
    />
  )
}

export function Input({
  id,
  label,
  error,
  className,
  disabled,
  ref,
  "aria-describedby": ariaDescribedBy,
  "aria-invalid": ariaInvalid,
  ...props
}: InputProps) {
  const generatedId = useId()
  const inputId = id ?? generatedId
  const errorId = `${inputId}-error`
  const hasError = error !== undefined && error.length > 0
  const describedBy = joinClasses(
    ariaDescribedBy,
    hasError ? errorId : undefined,
  )

  return (
    <div className="space-y-1">
      <label htmlFor={inputId} className={LABEL_BASE}>
        {label}
      </label>
      <input
        {...props}
        ref={ref}
        id={inputId}
        disabled={disabled}
        aria-invalid={hasError ? true : ariaInvalid}
        aria-describedby={describedBy.length > 0 ? describedBy : undefined}
        className={joinClasses(
          FIELD_BASE,
          hasError ? FIELD_BORDER_ERROR : FIELD_BORDER_NORMAL,
          className,
        )}
      />
      {hasError ? (
        <p id={errorId} role="alert" className={ERROR_TEXT}>
          {error}
        </p>
      ) : null}
    </div>
  )
}

export function Select({
  id,
  label,
  options,
  value,
  onChange,
  chooseLabel,
  error,
  className,
  disabled,
  ref,
  "aria-describedby": ariaDescribedBy,
  "aria-invalid": ariaInvalid,
  ...props
}: SelectProps) {
  const generatedId = useId()
  const selectId = id ?? generatedId
  const errorId = `${selectId}-error`
  const hasError = error !== undefined && error.length > 0
  const describedBy = joinClasses(
    ariaDescribedBy,
    hasError ? errorId : undefined,
  )

  return (
    <div className="space-y-1">
      <label htmlFor={selectId} className={LABEL_BASE}>
        {label}
      </label>
      <select
        {...props}
        ref={ref}
        id={selectId}
        value={value}
        onChange={onChange}
        disabled={disabled}
        aria-invalid={hasError ? true : ariaInvalid}
        aria-describedby={describedBy.length > 0 ? describedBy : undefined}
        className={joinClasses(
          FIELD_BASE,
          hasError ? FIELD_BORDER_ERROR : FIELD_BORDER_NORMAL,
          className,
        )}
      >
        {chooseLabel !== undefined ? (
          <option value="">{chooseLabel}</option>
        ) : null}
        {options.map((option) => (
          <option
            key={option.value}
            value={option.value}
            disabled={option.disabled}
          >
            {option.label}
          </option>
        ))}
      </select>
      {hasError ? (
        <p id={errorId} role="alert" className={ERROR_TEXT}>
          {error}
        </p>
      ) : null}
    </div>
  )
}
