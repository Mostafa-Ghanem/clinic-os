import { type ReactNode, useId, useState } from "react"
import { Select } from "./controls.tsx"

export type UiLocale = "ar" | "en"

export interface DatePickerLabels {
  readonly day: string
  readonly month: string
  readonly year: string
  readonly choose: string
}

export interface DatePickerProps {
  readonly id?: string | undefined
  readonly legend?: string | undefined
  readonly value: string
  readonly onChange: (value: string) => void
  readonly locale: UiLocale
  readonly minYear: number
  readonly maxYear: number
  readonly labels: DatePickerLabels
  readonly disabled?: boolean | undefined
  readonly error?: string | undefined
}

export interface DataTableColumn<Row> {
  readonly key: string
  readonly label: string
  readonly cell: (row: Row) => ReactNode
}

export interface DataTableProps<Row> {
  readonly columns: readonly DataTableColumn<Row>[]
  readonly rows: readonly Row[]
  readonly getRowKey: (row: Row) => string
  readonly caption: string
  readonly emptyLabel: string
}

export interface DateParts {
  readonly year: string
  readonly month: string
  readonly day: string
}

const DATE_VALUE_PATTERN = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/

export function daysInMonth(year: number, month: number): number {
  if (
    !Number.isInteger(year) ||
    !Number.isInteger(month) ||
    month < 1 ||
    month > 12
  ) {
    throw new RangeError("Month must be an integer between 1 and 12")
  }
  if (month === 2) {
    const isLeap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
    return isLeap ? 29 : 28
  }
  return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31
}

function parseDateParts(value: string): DateParts {
  const match = DATE_VALUE_PATTERN.exec(value)
  if (match === null) {
    return { year: "", month: "", day: "" }
  }
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) {
    return { year: "", month: "", day: "" }
  }
  return {
    year: String(year),
    month: String(month),
    day: String(day),
  }
}

function formatDateValue(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`
}

export function resolveDateChange(
  current: DateParts,
  field: keyof DateParts,
  nextValue: string,
): { readonly parts: DateParts; readonly value: string | null } {
  const updated: DateParts = { ...current, [field]: nextValue }

  let clampedDay = updated.day
  if (updated.month !== "" && clampedDay !== "") {
    const referenceYear = updated.year !== "" ? Number(updated.year) : 2000
    const maxDay = daysInMonth(referenceYear, Number(updated.month))
    if (Number(clampedDay) > maxDay) {
      clampedDay = String(maxDay)
    }
  }

  const parts: DateParts = {
    year: updated.year,
    month: updated.month,
    day: clampedDay,
  }

  if (parts.year !== "" && parts.month !== "" && parts.day !== "") {
    return {
      parts,
      value: formatDateValue(
        Number(parts.year),
        Number(parts.month),
        Number(parts.day),
      ),
    }
  }

  return { parts, value: null }
}

export function DatePicker({
  id,
  legend,
  value,
  onChange,
  locale,
  minYear,
  maxYear,
  labels,
  disabled,
  error,
}: DatePickerProps) {
  const generatedId = useId()
  const baseId = id ?? generatedId
  const [draft, setDraft] = useState<DateParts>(() => parseDateParts(value))
  const [trackedValue, setTrackedValue] = useState(value)

  if (value !== trackedValue) {
    setTrackedValue(value)
    setDraft(parseDateParts(value))
  }

  const parts = draft
  const numberFormatter = new Intl.NumberFormat(locale, { useGrouping: false })
  const monthFormatter = new Intl.DateTimeFormat(locale, {
    timeZone: "UTC",
    calendar: "gregory",
    month: "long",
  })

  const maxDay =
    parts.month !== ""
      ? daysInMonth(
          parts.year !== "" ? Number(parts.year) : 2000,
          Number(parts.month),
        )
      : 31

  const dayOptions = Array.from({ length: maxDay }, (_, index) => {
    const day = index + 1
    return { value: String(day), label: numberFormatter.format(day) }
  })

  const monthOptions = Array.from({ length: 12 }, (_, index) => {
    const month = index + 1
    const label = monthFormatter.format(new Date(Date.UTC(2000, index, 15)))
    return { value: String(month), label }
  })

  const yearCount = Math.max(0, maxYear - minYear + 1)
  const yearOptions = Array.from({ length: yearCount }, (_, index) => {
    const year = minYear + index
    return { value: String(year), label: numberFormatter.format(year) }
  })

  function handleFieldChange(field: keyof DateParts, nextValue: string) {
    const resolved = resolveDateChange(parts, field, nextValue)
    setDraft(resolved.parts)
    if (resolved.value !== null) {
      setTrackedValue(resolved.value)
      onChange(resolved.value)
    } else if (value !== "") {
      setTrackedValue("")
      onChange("")
    }
  }

  const errorId = `${baseId}-error`
  const hasError = error !== undefined && error.length > 0

  return (
    <fieldset
      id={baseId}
      disabled={disabled}
      aria-describedby={hasError ? errorId : undefined}
      className="m-0 space-y-2 border-0 p-0"
    >
      {legend !== undefined ? (
        <legend className="text-start text-sm font-medium text-slate-900">
          {legend}
        </legend>
      ) : null}
      <div className="grid grid-cols-3 gap-2">
        <Select
          id={`${baseId}-day`}
          label={labels.day}
          chooseLabel={labels.choose}
          options={dayOptions}
          value={parts.day}
          disabled={disabled}
          onChange={(event) => handleFieldChange("day", event.target.value)}
        />
        <Select
          id={`${baseId}-month`}
          label={labels.month}
          chooseLabel={labels.choose}
          options={monthOptions}
          value={parts.month}
          disabled={disabled}
          onChange={(event) => handleFieldChange("month", event.target.value)}
        />
        <Select
          id={`${baseId}-year`}
          label={labels.year}
          chooseLabel={labels.choose}
          options={yearOptions}
          value={parts.year}
          disabled={disabled}
          onChange={(event) => handleFieldChange("year", event.target.value)}
        />
      </div>
      {hasError ? (
        <p
          id={errorId}
          role="alert"
          className="text-start text-sm text-red-700"
        >
          {error}
        </p>
      ) : null}
    </fieldset>
  )
}

export function DataTable<Row>({
  columns,
  rows,
  getRowKey,
  caption,
  emptyLabel,
}: DataTableProps<Row>) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-start text-sm">
        <caption className="mb-2 text-start text-sm font-medium text-slate-700">
          {caption}
        </caption>
        <thead>
          <tr className="border-b border-slate-200 bg-slate-50">
            {columns.map((column) => (
              <th
                key={column.key}
                scope="col"
                className="ps-3 pe-3 py-2 text-start font-medium text-slate-900"
              >
                {column.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 ? (
            <tr>
              <td
                colSpan={Math.max(columns.length, 1)}
                className="ps-3 pe-3 py-6 text-center text-slate-600"
              >
                {emptyLabel}
              </td>
            </tr>
          ) : (
            rows.map((row) => (
              <tr key={getRowKey(row)} className="border-b border-slate-200">
                {columns.map((column) => (
                  <td
                    key={column.key}
                    className="ps-3 pe-3 py-2 text-start text-slate-900"
                  >
                    {column.cell(row)}
                  </td>
                ))}
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  )
}
