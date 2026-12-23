import type { Locale, TranslationKey } from "@clinic-os/i18n"
import { direction, featureTranslator, translate } from "@clinic-os/i18n"
import {
  type BookingPhoneMatchAction,
  type BookingPhoneMatchItem,
  bookingPhoneMatchListResponseSchema,
  bookingPhoneMatchResolveResponseSchema,
} from "@clinic-os/shared/booking"
import { hasPermission, type Role } from "@clinic-os/shared/permissions"
import { Button } from "@clinic-os/ui/controls"
import { Dialog } from "@clinic-os/ui/overlays"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import { ApiError, apiRequest, formatCairoDateTime } from "../../lib/client.ts"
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
  const [errorMessage, setErrorMessage] = useState<TranslationKey | null>(null)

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
      setErrorMessage(errorKey(failure))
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
          {translate(locale, errorMessage)}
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
            </div>
            {canResolve ? (
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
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
          title={
            confirming.action === "link"
              ? t(locale, "confirmLinkTitle")
              : t(locale, "confirmDismissTitle")
          }
          description={
            confirming.action === "link"
              ? t(locale, "confirmLinkBody")
              : t(locale, "confirmDismissBody")
          }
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
                onClick={() => void resolve.mutateAsync(confirming)}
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
