import type { Locale } from "@clinic-os/i18n"
import { direction, featureTranslator } from "@clinic-os/i18n"
import { appointmentStatusSchema } from "@clinic-os/shared/appointments"
import { waitlistTokenSchema } from "@clinic-os/shared/waitlist"
import { Button } from "@clinic-os/ui/controls"
import { useQuery } from "@tanstack/react-query"
import { useEffect, useRef, useState } from "react"
import type { ResponseSchema } from "../../lib/client.ts"
import { Code, LocalDate } from "../../lib/text.tsx"
import {
  type LinkFailure,
  linkFailure,
  postLink,
  takeLinkToken,
} from "../previsit-form/link.ts"
import ar from "./ar.json" with { type: "json" }
import en from "./en.json" with { type: "json" }

const t = featureTranslator(ar, en)

type Offer = {
  readonly clinicName: string
  readonly startsAt: string
  readonly expiresAt: string
}
export type Answer =
  | { readonly outcome: "declined" }
  | {
      readonly outcome: "booked"
      readonly bookingCode: string
      readonly startsAt: string
      readonly status: string
      readonly depositStatus: "none" | "pending"
    }

const record = (input: unknown): Record<string, unknown> => {
  if (typeof input !== "object" || input === null)
    throw new TypeError("Invalid waiting list response")
  return input as Record<string, unknown>
}
const string = (input: unknown): string => {
  if (typeof input !== "string")
    throw new TypeError("Invalid waiting list response")
  return input
}

const offerSchema: ResponseSchema<Offer> = {
  parse(input) {
    const value = record(input)
    return {
      clinicName: string(value.clinicName),
      startsAt: string(value.startsAt),
      expiresAt: string(value.expiresAt),
    }
  },
}

export const answerSchema: ResponseSchema<Answer> = {
  parse(input) {
    const value = record(input)
    if (value.outcome === "declined") return { outcome: "declined" }
    const deposit = value.depositStatus
    if (
      value.outcome !== "booked" ||
      (deposit !== "none" && deposit !== "pending")
    )
      throw new TypeError("Invalid waiting list response")
    return {
      outcome: "booked",
      bookingCode: string(value.bookingCode),
      startsAt: string(value.startsAt),
      status: appointmentStatusSchema.parse(value.status),
      depositStatus: deposit,
    }
  },
}

const CARD = "space-y-3 rounded-xl border border-line bg-surface p-4"

export function WaitlistOfferPage({
  locale,
  linkToken,
}: {
  readonly locale: Locale
  readonly linkToken?: string | null | undefined
}) {
  const [token] = useState(() =>
    linkToken === undefined ? takeLinkToken(waitlistTokenSchema) : linkToken,
  )
  // Viewing only reads: nothing is accepted until a button is pressed.
  const view = useQuery({
    queryKey: ["public-waitlist", token],
    queryFn: () => postLink("/v1/public/waitlist/view", offerSchema, { token }),
    enabled: token !== null,
    retry: false,
    staleTime: Number.POSITIVE_INFINITY,
    refetchOnWindowFocus: false,
  })
  const [answer, setAnswer] = useState<Answer | null>(null)
  const [failure, setFailure] = useState<LinkFailure | null>(null)
  const [busy, setBusy] = useState(false)
  const result = useRef<HTMLParagraphElement>(null)
  useEffect(() => {
    if (answer || failure) result.current?.focus()
  }, [answer, failure])

  async function respond(action: "accept" | "decline") {
    if (busy) return
    setBusy(true)
    setFailure(null)
    try {
      setAnswer(
        await postLink("/v1/public/waitlist/respond", answerSchema, {
          token,
          action,
        }),
      )
    } catch (caught: unknown) {
      setFailure(linkFailure(caught))
    } finally {
      setBusy(false)
    }
  }

  const viewFailure =
    token === null ? "invalid" : view.isError ? linkFailure(view.error) : null
  const time = (value: string) => (
    <LocalDate locale={locale} value={value} format="dateTime" />
  )
  // Once the offer is gone there is nothing left to press.
  const closed = failure === "taken" || failure === "invalid"

  return (
    <section
      lang={locale}
      dir={direction(locale)}
      className="mx-auto w-full max-w-xl space-y-4 text-start"
    >
      <h1 className="text-2xl">{t(locale, "title")}</h1>
      {viewFailure !== null ? (
        <div className={CARD}>
          <p role="alert">{t(locale, viewFailure)}</p>
          {viewFailure === "invalid" ? null : (
            <Button onClick={() => void view.refetch()}>
              {t(locale, "retry")}
            </Button>
          )}
        </div>
      ) : view.data === undefined ? (
        <p role="status">{t(locale, "loading")}</p>
      ) : answer !== null ? (
        <div className={CARD}>
          <p ref={result} tabIndex={-1} className="text-lg font-semibold">
            {t(
              locale,
              answer.outcome === "declined"
                ? "declined"
                : answer.status === "confirmed"
                  ? "booked"
                  : "pending",
            )}
          </p>
          {answer.outcome === "booked" ? (
            <>
              <p className="text-2xl font-semibold">{time(answer.startsAt)}</p>
              <p>
                {t(locale, "code")}:{" "}
                <span className="text-2xl font-semibold">
                  <Code>{answer.bookingCode}</Code>
                </span>
              </p>
              <p>
                {t(
                  locale,
                  answer.depositStatus === "pending"
                    ? "depositDue"
                    : "noDeposit",
                )}
              </p>
              <p className="text-muted">{t(locale, "keepCode")}</p>
            </>
          ) : null}
        </div>
      ) : (
        <div className={CARD}>
          <p className="text-lg font-semibold">{view.data.clinicName}</p>
          <p className="text-3xl font-semibold">{time(view.data.startsAt)}</p>
          <p className="text-muted">
            {t(locale, "until")} {time(view.data.expiresAt)}
          </p>
          {failure !== null ? (
            <p
              ref={result}
              role="alert"
              tabIndex={-1}
              className="rounded-lg bg-warn-soft px-4 py-3 text-warn"
            >
              {t(locale, failure)}
            </p>
          ) : null}
          {closed ? null : (
            <div className="grid gap-3 sm:grid-cols-2">
              <Button
                size="big"
                disabled={busy}
                onClick={() => void respond("accept")}
              >
                {busy ? t(locale, "sending") : t(locale, "accept")}
              </Button>
              <Button
                size="big"
                variant="secondary"
                disabled={busy}
                onClick={() => void respond("decline")}
              >
                {t(locale, "decline")}
              </Button>
            </div>
          )}
        </div>
      )}
    </section>
  )
}
