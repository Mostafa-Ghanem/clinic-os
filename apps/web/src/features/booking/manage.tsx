import type { Locale } from "@clinic-os/i18n"
import { direction, featureTranslator, translate } from "@clinic-os/i18n"
import * as booking from "@clinic-os/shared/booking"
import { cairoDate } from "@clinic-os/shared/free-slots"
import { Button, Input } from "@clinic-os/ui/controls"
import { useQuery } from "@tanstack/react-query"
import { useEffect, useRef, useState } from "react"
import {
  ApiError,
  apiRequest,
  formatCairoDateTime,
  type ResponseSchema,
} from "../../lib/client.ts"
import { Code } from "../../lib/text.tsx"
import { ConfirmCancel } from "../confirm-cancel.tsx"
import type { BookingSummary } from "./confirm.tsx"
import arMessages from "./manage/ar.json" with { type: "json" }
import enMessages from "./manage/en.json" with { type: "json" }
import { getPublicSlots, slotLabel } from "./picker.tsx"

const t = featureTranslator(arMessages, enMessages)
type Key = keyof typeof arMessages

const envelope = <T,>(schema: ResponseSchema<T>): ResponseSchema<T> => ({
  parse: (value) => {
    if (typeof value !== "object" || value === null || !("data" in value))
      throw new TypeError("Invalid booking manage response")
    return schema.parse(value.data)
  },
})

const managePath = (slug: string) =>
  `/v1/public/clinics/${encodeURIComponent(booking.publicClinicSlugSchema.parse(slug))}/manage`

export const submitManageAction = (
  slug: string,
  input: booking.PublicManageRequest,
) =>
  apiRequest(managePath(slug), envelope(booking.publicManageResponseSchema), {
    method: "POST",
    body: booking.publicManageRequestSchema.parse(input),
  })

export const canManageBooking = (
  receipt: booking.PublicBookingReceipt,
  now = Date.now(),
): boolean =>
  receipt.manageToken !== null &&
  receipt.status !== "cancelled" &&
  Date.parse(receipt.startsAt) > now

export function manageErrorKey(error: unknown): Key | "rateLimited" {
  if (error instanceof ApiError && error.status === 429) return "rateLimited"
  if (error instanceof ApiError && error.status === 409) return "conflict"
  return "manageError"
}

export interface BookingManageProps {
  readonly locale: Locale
  readonly slug: string
  readonly receipt: booking.PublicBookingReceipt
  readonly summary: BookingSummary
  readonly onReceipt: (next: booking.PublicBookingReceipt) => void
  readonly onNewBooking?: () => void
  readonly now?: number
}

export function BookingManage({
  locale,
  slug,
  receipt,
  summary,
  onReceipt,
  onNewBooking,
  now = Date.now(),
}: BookingManageProps) {
  const [date, setDate] = useState(() => cairoDate(receipt.startsAt))
  const [startsAt, setStartsAt] = useState("")
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<Key | null>(null)
  const [error, setError] = useState<Key | "rateLimited" | null>(null)
  const locked = useRef(false)

  const active = canManageBooking(receipt, now)
  const depositPaid = receipt.depositStatus === "paid"
  const slotsQuery = useQuery({
    queryKey: [
      "public-booking-manage-slots",
      slug,
      date,
      summary.branchId,
      summary.providerId,
      summary.serviceId,
    ] as const,
    queryFn: ({ signal }) =>
      getPublicSlots(
        slug,
        {
          date,
          branchId: summary.branchId,
          providerId: summary.providerId,
          serviceId: summary.serviceId,
        },
        signal,
      ),
    enabled: active && !depositPaid,
    retry: false,
  })
  const slots = slotsQuery.data?.available ?? []
  // The booking was just made: the code is what to read next.
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => heading.current?.focus(), [])
  // Cancelling removes the button that held focus.
  useEffect(() => {
    if (receipt.status === "cancelled") heading.current?.focus()
  }, [receipt.status])

  async function runAction(input: booking.PublicManageRequest, okNotice: Key) {
    if (locked.current) return
    locked.current = true
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const next = await submitManageAction(slug, input)
      onReceipt(next)
      setStartsAt("")
      setNotice(okNotice)
    } catch (failure: unknown) {
      setError(manageErrorKey(failure))
    } finally {
      locked.current = false
      setBusy(false)
    }
  }

  const statusText =
    receipt.status === "cancelled"
      ? t(locale, "cancelled")
      : receipt.status === "booked"
        ? t(locale, "pendingApproval")
        : t(locale, "confirmed")

  return (
    <section
      lang={locale}
      dir={direction(locale)}
      className="mx-auto w-full max-w-xl space-y-4"
    >
      <div className="space-y-3 rounded-xl border border-line bg-surface p-4">
        <h2 ref={heading} tabIndex={-1} className="text-xl font-semibold">
          {t(locale, "title")}
        </h2>
        <p role="status" className="font-semibold">
          {statusText}
        </p>
        <p>
          {t(locale, "bookingCode")}:{" "}
          <span className="text-2xl font-semibold">
            <Code>{receipt.bookingCode}</Code>
          </span>
        </p>
        <p>
          {t(locale, "date")}:{" "}
          <bdi dir="auto">{formatCairoDateTime(receipt.startsAt, locale)}</bdi>
        </p>
        {receipt.depositStatus === "pending" ? (
          <p>{t(locale, "depositPending")}</p>
        ) : depositPaid ? (
          <p>{t(locale, "depositPaid")}</p>
        ) : null}
        {receipt.status !== "cancelled" ? (
          <p className="rounded-lg bg-warn-soft px-3 py-2 text-warn">
            {t(locale, "keepCode")}
          </p>
        ) : null}
      </div>
      {notice ? (
        <p role="status" className="rounded-lg bg-ok-soft px-4 py-3 text-ok">
          {t(locale, notice)}
        </p>
      ) : null}
      {error ? (
        <p
          role="alert"
          className="rounded-lg bg-danger-soft px-4 py-3 text-danger"
        >
          {error === "rateLimited"
            ? translate(locale, "errors.rateLimited")
            : t(locale, error)}
        </p>
      ) : null}
      {active && receipt.manageToken ? (
        <div className="space-y-4">
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              disabled={busy}
              onClick={() =>
                void runAction(
                  {
                    token: receipt.manageToken as string,
                    action: "acknowledge",
                  },
                  "updated",
                )
              }
            >
              {t(locale, "acknowledge")}
            </Button>
            <Button
              type="button"
              variant="secondary"
              disabled={busy}
              onClick={() =>
                void runAction(
                  { token: receipt.manageToken as string, action: "stop" },
                  "stopped",
                )
              }
            >
              {t(locale, "stopReminders")}
            </Button>
          </div>
          {!depositPaid ? (
            <>
              <Input
                type="date"
                dir="ltr"
                label={t(locale, "newDate")}
                value={date}
                onChange={(event) => {
                  setDate(event.target.value)
                  setStartsAt("")
                }}
              />
              {slotsQuery.isPending ? (
                <p role="status">{translate(locale, "services.loading")}</p>
              ) : slots.length === 0 ? (
                <p role="status">{t(locale, "noSlots")}</p>
              ) : (
                <fieldset className="m-0 border-0 p-0">
                  <legend className="mb-2 text-[0.9375rem] font-semibold">
                    {t(locale, "newTime")}
                  </legend>
                  <div className="grid grid-cols-[repeat(auto-fill,minmax(7.5rem,1fr))] gap-2">
                    {slots.map((row) => (
                      <Button
                        key={row.startsAt}
                        variant="secondary"
                        className="px-2 aria-pressed:border-pri aria-pressed:bg-pri-soft aria-pressed:inset-ring aria-pressed:inset-ring-pri"
                        aria-pressed={startsAt === row.startsAt}
                        onClick={() => setStartsAt(row.startsAt)}
                      >
                        <bdi dir="ltr">
                          {slotLabel(row.startsAt, row.endsAt, locale)}
                        </bdi>
                      </Button>
                    ))}
                  </div>
                </fieldset>
              )}
              <div className="flex flex-wrap gap-2 pt-3">
                <Button
                  type="button"
                  disabled={busy || !startsAt}
                  onClick={() =>
                    void runAction(
                      {
                        token: receipt.manageToken as string,
                        action: "reschedule",
                        startsAt,
                      },
                      "updated",
                    )
                  }
                >
                  {t(locale, "reschedule")}
                </Button>
                <ConfirmCancel
                  triggerLabel={t(locale, "cancel")}
                  title={t(locale, "cancelTitle")}
                  description={t(locale, "cancelWarning")}
                  confirmLabel={t(locale, "cancelYes")}
                  keepLabel={t(locale, "cancelNo")}
                  disabled={busy}
                  onConfirm={() =>
                    void runAction(
                      {
                        token: receipt.manageToken as string,
                        action: "cancel",
                      },
                      "cancelled",
                    )
                  }
                />
              </div>
            </>
          ) : null}
        </div>
      ) : (
        <div className="space-y-3">
          {receipt.status !== "cancelled" ? (
            <p role="status">{t(locale, "expired")}</p>
          ) : null}
          {onNewBooking ? (
            <Button type="button" onClick={onNewBooking}>
              {t(locale, "newBooking")}
            </Button>
          ) : null}
        </div>
      )}
    </section>
  )
}
