import type { Locale } from "@clinic-os/i18n"
import { direction, featureTranslator, translate } from "@clinic-os/i18n"
import * as booking from "@clinic-os/shared/booking"
import { Button, Input } from "@clinic-os/ui/controls"
import type { FormEvent, ReactNode } from "react"
import { useEffect, useRef, useState } from "react"
import {
  ApiError,
  apiRequest,
  formatCairoDateTime12,
  formatEgp,
  type ResponseSchema,
} from "../../lib/client.ts"
import { Code } from "../../lib/text.tsx"
import { normalizeMobile } from "../patients/form.tsx"
import arMessages from "./confirm/ar.json" with { type: "json" }
import enMessages from "./confirm/en.json" with { type: "json" }
import { clearDraft, loadDraft, saveDraft } from "./draft.ts"

const t = featureTranslator(arMessages, enMessages)
type Key = keyof typeof arMessages
// Returns a new single-use token from the bot-check widget. No widget is
// connected yet, so the form sends no token until a provider is chosen.
export type BotTokenSource = () => Promise<string>
type ErrorKey = Key | "invalid" | "rateLimited"
export type BookingSummary = {
  clinicName: string
  branchId: string
  branchName: string
  providerId: string
  providerName: string
  serviceId: string
  serviceName: string
  durationMin: number
  pricePiastres: number
  depositPiastres: number
  startsAt: string
}
type Draft = {
  fullName: string
  phoneE164: string
  code: string
  reminderOptIn: boolean
}
type Props = {
  locale: Locale
  slug: string
  summary: BookingSummary
  onReceipt?: (receipt: booking.PublicBookingReceipt) => void
  onReselect?: (reason?: "slotTaken") => void
  botToken?: BotTokenSource | undefined
}

const envelope = <T,>(schema: ResponseSchema<T>): ResponseSchema<T> => ({
  parse: (value) => {
    if (typeof value !== "object" || value === null || !("data" in value))
      throw new TypeError("Invalid booking response")
    return schema.parse(value.data)
  },
})
const path = (slug: string) =>
  `/v1/public/clinics/${encodeURIComponent(booking.publicClinicSlugSchema.parse(slug))}`
export const requestChallenge = async (
  slug: string,
  phoneE164: string,
  botToken?: BotTokenSource,
) =>
  apiRequest(
    `${path(slug)}/challenges`,
    envelope(booking.bookingChallengeResponseSchema),
    {
      method: "POST",
      body: booking.bookingChallengeRequestSchema.parse({
        phoneE164,
        ...(botToken === undefined ? {} : { botToken: await botToken() }),
      }),
    },
  )
export const submitOnlineBooking = async (
  slug: string,
  input: booking.PublicBookingRequest,
) => {
  const receipt = await apiRequest(
    `${path(slug)}/bookings`,
    envelope(booking.publicBookingReceiptSchema),
    { method: "POST", body: booking.publicBookingRequestSchema.parse(input) },
  )
  // Booked: the saved draft must not offer to book it again.
  clearDraft(slug)
  return receipt
}
// Patients type 010…; the server takes +2010….
export const patientPhone = (text: string) =>
  booking.bookingChallengeRequestSchema.safeParse({
    phoneE164: normalizeMobile(text) ?? "",
  })
export const challengeExpired = (expiresAt: string, now = Date.now()) =>
  Date.parse(expiresAt) <= now
export function bookingRequestFor(
  s: BookingSummary,
  draft: Draft,
  challenge: booking.BookingChallengeResponse,
) {
  return booking.publicBookingRequestSchema.parse({
    ...draft,
    challengeHandle: challenge.challengeHandle,
    branchId: s.branchId,
    providerId: s.providerId,
    serviceId: s.serviceId,
    startsAt: s.startsAt,
  })
}
export function confirmationError(error: unknown): ErrorKey {
  if (error instanceof ApiError && error.status === 429) return "rateLimited"
  if (error instanceof ApiError && error.status === 409) return "slotTaken"
  if (error instanceof ApiError && error.status === 403) return "botCheckFailed"
  if (
    error instanceof ApiError &&
    error.details?.some((detail) => detail.code === "invalid_code")
  )
    return "wrongCode"
  return "bookingError"
}

export function BookingConfirmation({
  locale,
  slug,
  summary,
  onReceipt,
  onReselect,
  botToken,
}: Props) {
  const [draft, setDraft] = useState<Draft>(() => {
    const saved = loadDraft(slug)
    return {
      fullName: saved?.fullName ?? "",
      phoneE164: saved?.phoneE164 ?? "",
      code: "",
      reminderOptIn: saved?.reminderOptIn ?? false,
    }
  })
  const [challenge, setChallenge] =
    useState<booking.BookingChallengeResponse | null>(null)
  const [receipt, setReceipt] = useState<booking.PublicBookingReceipt | null>(
    null,
  )
  const [error, setError] = useState<ErrorKey | null>(null)
  const [busy, setBusy] = useState(false)
  const [now, setNow] = useState(Date.now())
  const [retryAt, setRetryAt] = useState(0)
  const locked = useRef(false)
  const requestVersion = useRef(0)
  const errorRef = useRef<HTMLParagraphElement>(null)
  const update = (patch: Partial<Draft>) => {
    setDraft((value) => ({ ...value, ...patch }))
    const { code: _, ...details } = patch
    if (Object.keys(details).length > 0) saveDraft(slug, details)
  }
  useEffect(() => {
    if (challenge) {
      const id = window.setInterval(() => setNow(Date.now()), 1000)
      return () => window.clearInterval(id)
    }
  }, [challenge])
  // Arriving from the time buttons, the summary is what to read next.
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => heading.current?.focus(), [])
  useEffect(() => {
    if (error) errorRef.current?.focus()
  }, [error])

  async function sendCode() {
    if (locked.current || now < retryAt) return
    const phone = patientPhone(draft.phoneE164)
    if (!phone.success) {
      setError("invalid")
      return
    }
    locked.current = true
    setBusy(true)
    setError(null)
    try {
      const version = ++requestVersion.current
      const next = await requestChallenge(slug, phone.data.phoneE164, botToken)
      if (version === requestVersion.current) {
        setChallenge(next)
        update({ code: "" })
        setRetryAt(Date.now() + 60_000)
      }
    } catch (failure: unknown) {
      setError(confirmationError(failure))
    } finally {
      locked.current = false
      setBusy(false)
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (locked.current || !challenge) return
    if (challengeExpired(challenge.expiresAt)) {
      setError("expired")
      return
    }
    const input = booking.publicBookingRequestSchema.safeParse({
      ...draft,
      phoneE164: normalizeMobile(draft.phoneE164) ?? "",
      challengeHandle: challenge.challengeHandle,
      branchId: summary.branchId,
      providerId: summary.providerId,
      serviceId: summary.serviceId,
      startsAt: summary.startsAt,
    })
    if (!input.success) {
      setError("invalid")
      return
    }
    locked.current = true
    setBusy(true)
    setError(null)
    try {
      const value = await submitOnlineBooking(slug, input.data)
      setReceipt(value)
      onReceipt?.(value)
    } catch (failure: unknown) {
      setError(confirmationError(failure))
      if (failure instanceof ApiError && failure.status === 409) {
        setChallenge(null)
        update({ code: "" })
        onReselect?.("slotTaken")
      }
    } finally {
      locked.current = false
      setBusy(false)
    }
  }

  const expired =
    challenge !== null && challengeExpired(challenge.expiresAt, now)
  const seconds = challenge
    ? Math.max(0, Math.ceil((Date.parse(challenge.expiresAt) - now) / 1000))
    : 0
  const time = (instant: string) => (
    <bdi dir="auto">{formatCairoDateTime12(instant, locale)}</bdi>
  )
  const shell = "mx-auto w-full max-w-xl space-y-4"
  const card = "space-y-4 rounded-xl border border-line bg-surface p-4"
  if (receipt)
    return (
      <section lang={locale} dir={direction(locale)} className={shell}>
        <div className={card}>
          <p role="status" className="text-lg font-semibold">
            {receipt.status === "booked"
              ? t(locale, "pendingApproval")
              : t(locale, "confirmed")}
          </p>
          {receipt.depositStatus === "pending" ? (
            <p>{t(locale, "depositPending")}</p>
          ) : receipt.depositStatus === "paid" ? (
            <p>{t(locale, "depositPaid")}</p>
          ) : null}
          <p>
            {t(locale, "bookingCode")}: <Code>{receipt.bookingCode}</Code>
          </p>
          <p>
            {t(locale, "date")}: {time(receipt.startsAt)}
          </p>
        </div>
      </section>
    )
  const facts: readonly [string, ReactNode][] = [
    [t(locale, "date"), time(summary.startsAt)],
    [t(locale, "service"), summary.serviceName],
    [t(locale, "provider"), summary.providerName],
    [t(locale, "branch"), summary.branchName],
    [
      t(locale, "duration"),
      <>
        <bdi dir="ltr">{summary.durationMin}</bdi> {t(locale, "minutes")}
      </>,
    ],
    [
      t(locale, "price"),
      <bdi key="price" dir="ltr">
        {formatEgp(summary.pricePiastres, locale)}
      </bdi>,
    ],
    ...(summary.depositPiastres === 0
      ? []
      : [
          [
            t(locale, "deposit"),
            <bdi key="deposit" dir="ltr">
              {formatEgp(summary.depositPiastres, locale)}
            </bdi>,
          ] as [string, ReactNode],
        ]),
  ]
  return (
    <section lang={locale} dir={direction(locale)} className={shell}>
      <div className={card}>
        <h2 ref={heading} tabIndex={-1} className="text-xl font-semibold">
          {t(locale, "summary")}
        </h2>
        <p className="font-semibold">{summary.clinicName}</p>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
          {facts.map(([name, value]) => (
            <div key={name} className="contents">
              <dt className="text-muted">{name}</dt>
              <dd className="m-0 font-semibold">{value}</dd>
            </div>
          ))}
        </dl>
        {onReselect ? (
          <Button variant="secondary" onClick={() => onReselect()}>
            {t(locale, "changeTime")}
          </Button>
        ) : null}
      </div>
      <form onSubmit={(event) => void submit(event)} className={card}>
        <Input
          label={translate(locale, "ui.name")}
          value={draft.fullName}
          onChange={(event) => update({ fullName: event.target.value })}
          autoComplete="name"
          required
        />
        <Input
          label={t(locale, "phone")}
          type="tel"
          dir="ltr"
          value={draft.phoneE164}
          onChange={(event) => {
            requestVersion.current += 1
            update({ phoneE164: event.target.value, code: "" })
            setChallenge(null)
            setRetryAt(0)
          }}
          autoComplete="tel"
          inputMode="tel"
          required
        />
        {challenge ? (
          <>
            <Input
              label={t(locale, "code")}
              value={draft.code}
              onChange={(event) => update({ code: event.target.value })}
              dir="ltr"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              pattern="[0-9]{6}"
            />
            <p role="status">
              {expired
                ? t(locale, "expired")
                : t(locale, "codeExpires").replace(
                    "{seconds}",
                    String(seconds),
                  )}
            </p>
          </>
        ) : null}
        <label className="flex min-h-11 items-center gap-3 text-start">
          <input
            type="checkbox"
            className="size-5 flex-none"
            checked={draft.reminderOptIn}
            onChange={(event) =>
              update({ reminderOptIn: event.target.checked })
            }
          />
          {t(locale, "reminderOptIn")}
        </label>
        {error ? (
          <p ref={errorRef} role="alert" tabIndex={-1}>
            {error === "slotTaken" ||
            error === "expired" ||
            error === "botCheckFailed" ||
            error === "wrongCode"
              ? t(locale, error)
              : error === "invalid"
                ? translate(locale, "errors.validation")
                : error === "rateLimited"
                  ? translate(locale, "errors.rateLimited")
                  : translate(locale, "errors.internal")}
          </p>
        ) : null}
        {!challenge || expired ? (
          <Button
            type="button"
            size="big"
            className="w-full"
            disabled={busy || now < retryAt}
            onClick={() => void sendCode()}
          >
            {challenge ? t(locale, "resendCode") : t(locale, "requestCode")}
          </Button>
        ) : null}
        {challenge ? (
          <Button
            type="submit"
            size="big"
            className="w-full"
            disabled={busy || expired || draft.code.length !== 6}
          >
            {translate(locale, "app.booking")}
          </Button>
        ) : null}
      </form>
    </section>
  )
}
