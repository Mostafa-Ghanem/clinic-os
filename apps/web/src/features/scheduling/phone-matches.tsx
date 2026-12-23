import type { Locale, TranslationKey } from "@clinic-os/i18n"
import { direction, featureTranslator, translate } from "@clinic-os/i18n"
import {
  type BookingPhoneMatchAction,
  type BookingPhoneMatchItem,
  bookingPhoneMatchListResponseSchema,
  bookingPhoneMatchRefusalSchema,
  bookingPhoneMatchResolveResponseSchema,
} from "@clinic-os/shared/booking"
import { hasPermission, type Role } from "@clinic-os/shared/permissions"
import { Button } from "@clinic-os/ui/controls"
import { Dialog } from "@clinic-os/ui/overlays"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import {
  ApiError,
  apiRequest,
  formatCairoDateTime,
  formatCalendarDate,
} from "../../lib/client.ts"
import type { DayMembership } from "./doctor-day.tsx"
import arMessages from "./phone-matches/ar.json" with { type: "json" }
import enMessages from "./phone-matches/en.json" with { type: "json" }

const t = featureTranslator(arMessages, enMessages)

export type PhoneMatchItem = BookingPhoneMatchItem
export type PhoneMatchAction = BookingPhoneMatchAction

export type PendingConfirmation = {
  readonly match: PhoneMatchItem
  readonly action: PhoneMatchAction
}

export function canViewPhoneMatches(role: Role): boolean {
  return (
    hasPermission(role, "patients:read") &&
    hasPermission(role, "appointments:read")
  )
}

export function canResolvePhoneMatches(role: Role): boolean {
  return (
    hasPermission(role, "patients:write") &&
    hasPermission(role, "appointments:write")
  )
}

export function phoneMatchesQueryKey(clinicId: string) {
  return ["phone-matches", clinicId] as const
}

export function listPhoneMatches(clinicId: string, signal?: AbortSignal) {
  return apiRequest(
    `/v1/clinics/${encodeURIComponent(clinicId)}/booking-phone-matches`,
    bookingPhoneMatchListResponseSchema,
    { signal },
  )
}

export function resolvePhoneMatch(
  clinicId: string,
  matchId: string,
  action: PhoneMatchAction,
) {
  return apiRequest(
    `/v1/clinics/${encodeURIComponent(clinicId)}/booking-phone-matches/${encodeURIComponent(matchId)}/resolve`,
    bookingPhoneMatchResolveResponseSchema,
    { method: "POST", body: { action } },
  )
}

function errorKey(error: unknown): TranslationKey {
  return error instanceof ApiError ? error.messageKey : "errors.internal"
}

// Prefers the reason the server gave for refusing over the general message.
export function phoneMatchErrorText(error: unknown, locale: Locale): string {
  const code = error instanceof ApiError ? error.details?.[0]?.code : undefined
  const refusal = bookingPhoneMatchRefusalSchema.safeParse(code)
  return refusal.success
    ? t(locale, `refused_${refusal.data}`)
    : translate(locale, errorKey(error))
}

const CONFIRM_TEXT = {
  link: ["confirmLinkTitle", "confirmLinkBody"],
  dismiss: ["confirmDismissTitle", "confirmDismissBody"],
  undo: ["confirmUndoTitle", "confirmUndoBody"],
} as const

export type PhoneMatchReviewProps = {
  readonly locale: Locale
  readonly membership: DayMembership
}

export function PhoneMatchReview({
  locale,
  membership,
}: PhoneMatchReviewProps) {
  const queryClient = useQueryClient()
  const canView = canViewPhoneMatches(membership.role)
  const canResolve = canResolvePhoneMatches(membership.role)
  const [confirming, setConfirming] = useState<PendingConfirmation | null>(null)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)

  const query = useQuery({
    queryKey: phoneMatchesQueryKey(membership.clinicId),
    queryFn: ({ signal }) => listPhoneMatches(membership.clinicId, signal),
    enabled: canView,
  })

  const resolve = useMutation({
    mutationFn: (pending: PendingConfirmation) =>
      resolvePhoneMatch(membership.clinicId, pending.match.id, pending.action),
    onSuccess: async () => {
      setConfirming(null)
      setErrorMessage(null)
      await queryClient.invalidateQueries({
        queryKey: phoneMatchesQueryKey(membership.clinicId),
      })
      await queryClient.invalidateQueries({
        queryKey: ["appointments", membership.clinicId],
      })
    },
    onError: (failure) => {
      setErrorMessage(phoneMatchErrorText(failure, locale))
    },
  })

  const matches = query.data?.data ?? []
  if (!canView || matches.length === 0) return null

  return (
    <section
      lang={locale}
      dir={direction(locale)}
      className="mx-auto mt-4 max-w-5xl space-y-3 rounded-lg border border-amber-300 bg-amber-50 p-4 text-start"
    >
      <div>
        <h2 className="text-base font-semibold text-slate-900">
          {t(locale, "title")}
        </h2>
        <p className="text-sm text-slate-700">{t(locale, "hint")}</p>
      </div>

      {errorMessage ? (
        <p role="alert" className="text-sm text-red-700">
          {errorMessage}
        </p>
      ) : null}

      <ul className="space-y-2">
        {matches.map((match) => (
          <li
            key={match.id}
            className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-slate-200 bg-white p-3"
          >
            <div className="space-y-1 text-sm">
              <p>
                {t(locale, "bookingCode")}:{" "}
                <bdi dir="ltr">{match.bookingCode}</bdi> ·{" "}
                {t(locale, "appointmentTime")}:{" "}
                <bdi dir="auto">
                  {formatCairoDateTime(match.startsAt, locale)}
                </bdi>
              </p>
              <p>
                {t(locale, "newBooking")}: {match.newPatientName ?? "—"} ·{" "}
                {t(locale, "existingFile")}: {match.matchedPatientName ?? "—"}
              </p>
              <p>
                {t(locale, "existingBirthDate")}:{" "}
                {match.matchedPatientBirthDate === null
                  ? t(locale, "notRecorded")
                  : formatCalendarDate(
                      match.matchedPatientBirthDate,
                      locale,
                    )}{" "}
                · {t(locale, "existingPhone")}:{" "}
                <bdi dir="ltr">{match.phoneE164 ?? "—"}</bdi>
              </p>
              {match.phoneChanged ? (
                <p className="font-semibold text-red-700">
                  {t(locale, "phoneChanged")}
                </p>
              ) : null}
            </div>
            {canResolve && match.status !== "pending" ? (
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm">
                  {t(locale, match.status === "linked" ? "linked" : "separate")}
                </span>
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => {
                    setErrorMessage(null)
                    setConfirming({ match, action: "undo" })
                  }}
                >
                  {t(locale, "undo")}
                </Button>
              </div>
            ) : canResolve ? (
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  disabled={match.phoneChanged}
                  onClick={() => {
                    setErrorMessage(null)
                    setConfirming({ match, action: "link" })
                  }}
                >
                  {t(locale, "link")}
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => {
                    setErrorMessage(null)
                    setConfirming({ match, action: "dismiss" })
                  }}
                >
                  {t(locale, "dismiss")}
                </Button>
              </div>
            ) : null}
          </li>
        ))}
      </ul>

      {confirming ? (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open && !resolve.isPending) setConfirming(null)
          }}
          title={t(locale, CONFIRM_TEXT[confirming.action][0])}
          description={t(locale, CONFIRM_TEXT[confirming.action][1])}
          closeLabel={t(locale, "close")}
          trigger={<span className="hidden" />}
        >
          <div className="space-y-4">
            <p className="text-sm text-slate-700">
              {t(locale, "bookingCode")}:{" "}
              <bdi dir="ltr">{confirming.match.bookingCode}</bdi> ·{" "}
              {confirming.match.newPatientName ?? "—"} →{" "}
              {confirming.match.matchedPatientName ?? "—"}
            </p>
            {errorMessage ? (
              <p role="alert" className="text-sm text-red-700">
                {errorMessage}
              </p>
            ) : null}
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="secondary"
                disabled={resolve.isPending}
                onClick={() => setConfirming(null)}
              >
                {t(locale, "cancel")}
              </Button>
              <Button
                type="button"
                disabled={resolve.isPending}
                onClick={() => resolve.mutate(confirming)}
              >
                {t(locale, "confirm")}
              </Button>
            </div>
          </div>
        </Dialog>
      ) : null}
    </section>
  )
}
