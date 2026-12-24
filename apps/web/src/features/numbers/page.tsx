import type { Locale } from "@clinic-os/i18n"
import { direction, featureTranslator } from "@clinic-os/i18n"
import { clinicProfileSchema } from "@clinic-os/shared/administration"
import { cairoDate } from "@clinic-os/shared/free-slots"
import {
  type ClinicNumbers,
  clinicNumbersQuerySchema,
  clinicNumbersSchema,
} from "@clinic-os/shared/numbers"
import { Choice } from "@clinic-os/ui/choice"
import { Select } from "@clinic-os/ui/controls"
import { EmptyState, ErrorState, Loading } from "@clinic-os/ui/states"
import { useQuery } from "@tanstack/react-query"
import { useState } from "react"
import {
  apiRequest,
  formatCalendarDate,
  formatEgp,
  type ResponseSchema,
} from "../../lib/client.ts"
import ar from "./ar.json" with { type: "json" }
import en from "./en.json" with { type: "json" }

const t = featureTranslator(ar, en)

export type Period = "thisMonth" | "lastMonth"

// Cairo calendar days, both included. This month ends today.
export function periodRange(period: Period, now: Date) {
  const today = cairoDate(now.toISOString())
  const first = `${today.slice(0, 7)}-01`
  if (period === "thisMonth") return { from: first, to: today }
  const end = new Date(Date.parse(first) - 86_400_000)
    .toISOString()
    .slice(0, 10)
  return { from: `${end.slice(0, 7)}-01`, to: end }
}

const data = <T,>(schema: ResponseSchema<T>): ResponseSchema<T> => ({
  parse(input) {
    if (typeof input !== "object" || input === null || !("data" in input))
      throw new TypeError("Invalid response envelope")
    return schema.parse(input.data)
  },
})

const base = (clinicId: string) => `/v1/clinics/${encodeURIComponent(clinicId)}`

export function getClinicNumbers(
  clinicId: string,
  range: { readonly from: string; readonly to: string },
  branchId: string,
  signal?: AbortSignal,
): Promise<ClinicNumbers> {
  const { from, to } = clinicNumbersQuerySchema.parse({ ...range })
  const query = new URLSearchParams({ from, to })
  if (branchId !== "") query.set("branchId", branchId)
  return apiRequest(
    `${base(clinicId)}/numbers?${query}`,
    data(clinicNumbersSchema),
    { signal },
  )
}

export const numbersQueryKey = (
  clinicId: string,
  range: { readonly from: string; readonly to: string },
  branchId: string,
) => ["numbers", clinicId, range.from, range.to, branchId] as const

// An Egyptian week starts on Saturday; 1 is Monday.
const WEEK = [6, 7, 1, 2, 3, 4, 5] as const

const dayName = (weekday: number, locale: Locale) =>
  new Intl.DateTimeFormat(locale, { weekday: "long", timeZone: "UTC" }).format(
    // 1 January 2024 was a Monday.
    new Date(Date.UTC(2024, 0, weekday)),
  )

const hourLabel = (hour: number) => `${String(hour).padStart(2, "0")}:00`

const CARD = "rounded-xl border border-line bg-surface p-4"

function BusyHours({
  locale,
  rows,
}: {
  readonly locale: Locale
  readonly rows: ClinicNumbers["busyHours"]
}) {
  if (rows.length === 0)
    return <EmptyState title={t(locale, "noAppointments")} />
  const first = Math.min(...rows.map((row) => row.hour))
  const last = Math.max(...rows.map((row) => row.hour))
  const hours = Array.from({ length: last - first + 1 }, (_, i) => first + i)
  const top = rows.reduce((a, b) => (b.appointments > a.appointments ? b : a))
  const count = (weekday: number, hour: number) =>
    rows.find((row) => row.weekday === weekday && row.hour === hour)
      ?.appointments ?? 0
  return (
    <>
      <p className="mb-3 font-semibold">
        {t(locale, "busiest")
          .replace("{day}", dayName(top.weekday, locale))
          .replace("{hour}", hourLabel(top.hour))
          .replace("{count}", String(top.appointments))}
      </p>
      {/* A wide week scrolls inside its own box, which the keyboard reaches. */}
      <section
        // biome-ignore lint/a11y/noNoninteractiveTabindex: scrollable region
        tabIndex={0}
        aria-label={t(locale, "busy")}
        className="overflow-x-auto rounded-lg focus-visible:outline-3 focus-visible:outline-pri"
      >
        <table className="w-full border-separate border-spacing-1 text-center">
          <caption className="sr-only">{t(locale, "busyCaption")}</caption>
          <thead>
            <tr>
              <th scope="col" className="text-start text-sm text-muted">
                {t(locale, "day")}
              </th>
              {hours.map((hour) => (
                <th key={hour} scope="col" className="text-sm text-muted">
                  <bdi dir="ltr">{hourLabel(hour)}</bdi>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {WEEK.map((weekday) => (
              <tr key={weekday}>
                <th scope="row" className="pe-2 text-start whitespace-nowrap">
                  {dayName(weekday, locale)}
                </th>
                {hours.map((hour) => {
                  const value = count(weekday, hour)
                  return (
                    <td
                      key={hour}
                      className={`h-11 min-w-11 rounded-md ${
                        value === 0
                          ? "text-muted"
                          : value === top.appointments
                            ? "border-2 border-pri bg-pri-soft font-semibold"
                            : "bg-pri-soft"
                      }`}
                    >
                      {value}
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </>
  )
}

function Figures({
  locale,
  numbers,
}: {
  readonly locale: Locale
  readonly numbers: ClinicNumbers
}) {
  const { revenue, attendance } = numbers
  const money = (piastres: number) => (
    <bdi dir="ltr">{formatEgp(piastres, locale)}</bdi>
  )
  const big = "text-3xl font-semibold"
  return (
    <>
      <div className="grid gap-4 wide:grid-cols-3">
        <section className={CARD}>
          <h2 className="text-lg">{t(locale, "net")}</h2>
          <p className={big}>{money(revenue.netPiastres)}</p>
          <p className="text-muted">
            {t(locale, "collected")}: {money(revenue.collectedPiastres)}
          </p>
          <p className="text-muted">
            {t(locale, "refunded")}: {money(revenue.refundedPiastres)}
          </p>
        </section>
        <section className={CARD}>
          <h2 className="text-lg">{t(locale, "attendance")}</h2>
          {attendance.rateBasisPoints === null ? (
            <p className="text-xl font-semibold">{t(locale, "noData")}</p>
          ) : (
            <p className={big}>
              <bdi dir="ltr">
                {new Intl.NumberFormat(locale, {
                  style: "percent",
                  maximumFractionDigits: 1,
                }).format(attendance.rateBasisPoints / 10_000)}
              </bdi>
            </p>
          )}
          <dl className="grid grid-cols-[1fr_auto] gap-x-3 text-muted">
            {(["attended", "noShow", "unresolved", "cancelled"] as const).map(
              (key) => (
                <div key={key} className="contents">
                  <dt>{t(locale, key)}</dt>
                  <dd className="m-0 font-semibold text-ink">
                    {attendance[key]}
                  </dd>
                </div>
              ),
            )}
          </dl>
          <p className="mt-2 text-sm text-muted">
            {t(locale, "unresolvedNote")}
          </p>
        </section>
        <section className={CARD}>
          <h2 className="text-lg">{t(locale, "newPatients")}</h2>
          <p className={big}>{numbers.newPatients}</p>
        </section>
      </div>
      <section className={CARD}>
        <h2 className="mb-2 text-lg">{t(locale, "busy")}</h2>
        <BusyHours locale={locale} rows={numbers.busyHours} />
      </section>
    </>
  )
}

export function ClinicNumbersPage({
  locale,
  clinicId,
  now = new Date(),
}: {
  readonly locale: Locale
  readonly clinicId: string
  readonly now?: Date | undefined
}) {
  const [period, setPeriod] = useState<Period>("thisMonth")
  const [branchId, setBranchId] = useState("")
  const range = periodRange(period, now)
  const profile = useQuery({
    queryKey: ["administration", clinicId, "profile"],
    queryFn: ({ signal }) =>
      apiRequest(`${base(clinicId)}/profile`, data(clinicProfileSchema), {
        signal,
      }),
    retry: false,
  })
  const numbers = useQuery({
    queryKey: numbersQueryKey(clinicId, range, branchId),
    queryFn: ({ signal }) =>
      getClinicNumbers(clinicId, range, branchId, signal),
    retry: false,
  })
  const branches = profile.data?.branches ?? []

  return (
    <div
      lang={locale}
      dir={direction(locale)}
      className="mx-auto max-w-5xl space-y-4 text-start"
    >
      <h1 className="text-2xl">{t(locale, "title")}</h1>
      <div className="flex flex-wrap items-end gap-4">
        <Choice
          legend={t(locale, "period")}
          value={period}
          options={(["thisMonth", "lastMonth"] as const).map((value) => ({
            value,
            label: t(locale, value),
          }))}
          onChange={(value) =>
            setPeriod(value === "lastMonth" ? "lastMonth" : "thisMonth")
          }
        />
        {branches.length > 1 ? (
          <Select
            label={t(locale, "branch")}
            value={branchId}
            chooseLabel={t(locale, "allBranches")}
            options={branches.map((branch) => ({
              value: branch.id,
              label: branch.name,
            }))}
            onChange={(event) => setBranchId(event.target.value)}
          />
        ) : null}
      </div>
      <p className="text-muted">
        {t(locale, "range")
          .replace("{from}", formatCalendarDate(range.from, locale))
          .replace("{to}", formatCalendarDate(range.to, locale))}
      </p>
      {numbers.isPending ? (
        <Loading label={t(locale, "loading")} />
      ) : numbers.isError ? (
        <ErrorState
          title={t(locale, "failed")}
          retryLabel={t(locale, "retry")}
          onRetry={() => void numbers.refetch()}
        />
      ) : (
        <Figures locale={locale} numbers={numbers.data} />
      )}
    </div>
  )
}
