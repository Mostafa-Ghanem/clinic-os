import {
  type ChangeEventHandler,
  type ComponentPropsWithRef,
  useId,
} from "react"
import { Icon } from "./icons.tsx"

export type ButtonVariant =
  "default" | "secondary" | "tonal" | "danger" | "ghost"
export type ButtonSize = "md" | "big" | "icon"

export interface ButtonProps extends ComponentPropsWithRef<"button"> {
  variant?: ButtonVariant | undefined
  // "icon" is a square: give it an aria-label.
  size?: ButtonSize | undefined
}

export interface InputProps extends ComponentPropsWithRef<"input"> {
  label: string
  error?: string | undefined
}

export interface TextAreaProps extends ComponentPropsWithRef<"textarea"> {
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
  "focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-pri"

const BUTTON_BASE = `inline-flex items-center justify-center gap-2 rounded-lg border text-center font-semibold ${FOCUS_RING} motion-safe:transition-colors disabled:cursor-not-allowed disabled:opacity-50`

const BUTTON_SIZES: Readonly<Record<ButtonSize, string>> = {
  md: "min-h-11 px-4 py-2 text-base",
  big: "min-h-13 px-7 py-2 text-lg",
  icon: "size-11 flex-none p-0",
}

const BUTTON_VARIANTS: Readonly<Record<ButtonVariant, string>> = {
  default: "border-pri bg-pri text-on-pri enabled:hover:opacity-90",
  secondary: "border-field bg-surface text-ink enabled:hover:bg-pri-soft",
  tonal: "border-pri bg-pri-soft text-ink enabled:hover:border-2",
  danger:
    "border-danger-solid bg-danger-solid text-on-danger enabled:hover:opacity-90",
  ghost: "border-transparent bg-transparent text-ink enabled:hover:bg-pri-soft",
}

export const LABEL_CLASS =
  "block text-start text-[0.9375rem] font-semibold text-ink"

// 16px text: smaller text makes phones zoom into the field.
export const FIELD_CLASS = `block min-h-11 w-full rounded-lg border bg-surface px-3 py-2 text-start text-base text-ink ${FOCUS_RING} disabled:cursor-not-allowed disabled:bg-sunken disabled:opacity-60`

const FIELD_BORDER_NORMAL = "border-field"
const FIELD_BORDER_ERROR = "border-danger"
const ERROR_TEXT = "text-start text-sm text-danger"

export function cx(...parts: ReadonlyArray<string | undefined>): string {
  return parts
    .filter((part): part is string => part !== undefined && part.length > 0)
    .join(" ")
}

export function Button({
  variant = "default",
  size = "md",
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
      className={cx(
        BUTTON_BASE,
        BUTTON_SIZES[size],
        BUTTON_VARIANTS[variant],
        className,
      )}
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
  const describedBy = cx(ariaDescribedBy, hasError ? errorId : undefined)

  return (
    <div className="space-y-1">
      <label htmlFor={inputId} className={LABEL_CLASS}>
        {label}
      </label>
      <input
        {...props}
        ref={ref}
        id={inputId}
        disabled={disabled}
        aria-invalid={hasError ? true : ariaInvalid}
        aria-describedby={describedBy.length > 0 ? describedBy : undefined}
        className={cx(
          FIELD_CLASS,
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

export function TextArea({
  id,
  label,
  error,
  className,
  disabled,
  ref,
  "aria-describedby": ariaDescribedBy,
  "aria-invalid": ariaInvalid,
  ...props
}: TextAreaProps) {
  const generatedId = useId()
  const areaId = id ?? generatedId
  const errorId = `${areaId}-error`
  const hasError = error !== undefined && error.length > 0
  const describedBy = cx(ariaDescribedBy, hasError ? errorId : undefined)

  return (
    <div className="space-y-1">
      <label htmlFor={areaId} className={LABEL_CLASS}>
        {label}
      </label>
      <textarea
        {...props}
        ref={ref}
        id={areaId}
        disabled={disabled}
        aria-invalid={hasError ? true : ariaInvalid}
        aria-describedby={describedBy.length > 0 ? describedBy : undefined}
        className={cx(
          FIELD_CLASS,
          "min-h-18 resize-y field-sizing-content",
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
  const describedBy = cx(ariaDescribedBy, hasError ? errorId : undefined)

  return (
    <div className="space-y-1">
      <label htmlFor={selectId} className={LABEL_CLASS}>
        {label}
      </label>
      {/* The browser's own arrow sits on the border in RTL, so it is drawn here. */}
      <div className="relative">
        <select
          {...props}
          ref={ref}
          id={selectId}
          value={value}
          onChange={onChange}
          disabled={disabled}
          aria-invalid={hasError ? true : ariaInvalid}
          aria-describedby={describedBy.length > 0 ? describedBy : undefined}
          className={cx(
            FIELD_CLASS,
            "appearance-none pe-10",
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
        <Icon
          name="down"
          className="pointer-events-none absolute end-3 top-1/2 -translate-y-1/2 text-muted"
        />
      </div>
      {hasError ? (
        <p id={errorId} role="alert" className={ERROR_TEXT}>
          {error}
        </p>
      ) : null}
    </div>
  )
}
