import type { Locale, TranslationKey } from "@clinic-os/i18n"
import { direction, featureTranslator, translate } from "@clinic-os/i18n"
import { hasPermission, type Role } from "@clinic-os/shared/permissions"
import type { WaitlistEntry } from "@clinic-os/shared/waitlist"
import { Button } from "@clinic-os/ui/controls"
import { Dialog } from "@clinic-os/ui/overlays"
import { EmptyState, ErrorState, Loading } from "@clinic-os/ui/states"
import { Tag, type TagTone } from "@clinic-os/ui/tag"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import { ApiError } from "../../lib/client.ts"
import { ReviewGuard } from "../../lib/review-guard.tsx"
import { Code, LocalDate } from "../../lib/text.tsx"
import { getPatient } from "../patients/api.ts"
import { getAppointmentOptions } from "../scheduling/api.ts"
import { focusAfterClose } from "../scheduling/reception/focus.ts"
import { AddForm } from "./add-form.tsx"
import {
  getWaitlist,
  removeFromWaitlist,
  WAITLIST_PAGE_SIZE,
  waitlistKey,
} from "./api.ts"
import arMessages from "./ar.json" with { type: "json" }
import enMessages from "./en.json" with { type: "json" }

export const waitlistT = featureTranslator(arMessages, enMessages)
type Key = keyof typeof arMessages

export function canViewWaitlist(role: Role): boolean {
  return hasPermission(role, "appointments:read")
}

export function canChangeWaitlist(role: Role): boolean {
  return hasPermission(role, "appointments:write")
}

const STATUS_TONE: Readonly<Record<WaitlistEntry["status"], TagTone>> = {
  waiting: "waiting",
  offered: "brand",
  booked: "good",
  cancelled: "quiet",
}

const errorKey = (error: unknown): TranslationKey =>
  error instanceof ApiError ? error.messageKey : "errors.internal"

// A failed message leaves one next step: ring the patient.
function CallPatient({
  locale,
  clinicId,
  patientId,
  canReadPatient,
}: {
  readonly locale: Locale
  readonly clinicId: string
  readonly patientId: string
  readonly canReadPatient: boolean
}) {
  const patient = useQuery({
    queryKey: ["patients", clinicId, "waitlist-phone", patientId],
    queryFn: ({ signal }) => getPatient(clinicId, patientId, signal),
    enabled: canReadPatient,
  })
  const phone = patient.data?.phoneE164 ?? null
  return (
    <div
      role="alert"
      className="rounded-lg bg-danger-soft px-4 py-2 font-semibold text-danger"
    >
      <p>{waitlistT(locale, "sendFailed")}</p>
      {phone === null ? null : (
        <a
          className="inline-flex min-h-11 items-center underline"
          href={`tel:${phone}`}
        >
          {waitlistT(locale, "call")}&nbsp;<Code>{phone}</Code>
        </a>
      )}
    </div>
  )
}

type ScreenProps = {
  readonly locale: Locale
  readonly clinicId: string
  readonly role: Role
  // UTC instant used as "now".
  readonly now: string
}

export function WaitlistPage(props: ScreenProps) {
  // A clinic switch remounts the screen.
  return <WaitlistScreen key={props.clinicId} {...props} />
}

function WaitlistScreen({ locale, clinicId, role, now }: ScreenProps) {
  const queryClient = useQueryClient()
  const t = (key: Key) => waitlistT(locale, key)
  const base = (key: TranslationKey) => translate(locale, key)
  const canView = canViewWaitlist(role)
  const canWrite = canChangeWaitlist(role)
  const canReadPatient = hasPermission(role, "patients:read")
  const [page, setPage] = useState(1)
  const [adding, setAdding] = useState(false)
  const [added, setAdded] = useState<string | null>(null)
  const [removing, setRemoving] = useState<WaitlistEntry | null>(null)

  const list = useQuery({
    queryKey: [...waitlistKey(clinicId), page],
    queryFn: ({ signal }) => getWaitlist(clinicId, page, signal),
    enabled: canView,
    // Offers are answered from the patient's phone.
    refetchInterval: 30_000,
  })
  const options = useQuery({
    queryKey: ["appointments", clinicId, "options"],
    queryFn: ({ signal }) => getAppointmentOptions(clinicId, signal),
    enabled: canView,
  })
  const remove = useMutation({
    mutationFn: (entry: WaitlistEntry) =>
      removeFromWaitlist(clinicId, entry.id),
    onMutate: () => setAdded(null),
    onSettled: async (_data, _error, entry) => {
      setRemoving(null)
      await queryClient.invalidateQueries({ queryKey: waitlistKey(clinicId) })
      // The entry's button is gone once it is removed.
      focusAfterClose(`[data-remove="${entry.id}"]`, "main header button")
    },
  })

  const known = options.data?.data
  const provider = new Map(known?.providers.map((p) => [p.id, p.name]))
  const branch = new Map(known?.branches.map((b) => [b.id, b.name]))
  const service = new Map(
    known?.services.map((s) => [
      s.id,
      locale === "en" ? (s.nameEn ?? s.nameAr) : s.nameAr,
    ]),
  )
  const entries = list.data?.data ?? []
  const total = list.data?.total ?? 0

  return (
    <div
      className="mx-auto max-w-3xl space-y-4 text-start"
      lang={locale}
      dir={direction(locale)}
    >
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-[1.75rem] font-semibold">{t("title")}</h1>
        {canWrite && known !== undefined ? (
          <Dialog
            open={adding}
            onOpenChange={setAdding}
            title={t("add")}
            description={t("addHint")}
            closeLabel={base("ui.close")}
            trigger={<Button onClick={() => setAdded(null)}>{t("add")}</Button>}
          >
            <AddForm
              locale={locale}
              clinicId={clinicId}
              options={known}
              now={now}
              onAdded={(name) => {
                setAdding(false)
                setPage(1)
                setAdded(name)
              }}
            />
          </Dialog>
        ) : null}
      </header>

      {added === null ? null : (
        <p role="status" className="rounded-lg bg-ok-soft px-4 py-2 text-ok">
          {t("added")} {added}
        </p>
      )}
      {remove.isError ? (
        <p
          role="alert"
          className="rounded-lg bg-danger-soft px-4 py-2 text-danger"
        >
          {base(errorKey(remove.error))}
        </p>
      ) : null}
      {options.isError ? (
        <ErrorState
          title={base(errorKey(options.error))}
          retryLabel={t("retry")}
          onRetry={() => void options.refetch()}
        />
      ) : null}

      {!canView ? (
        <p role="status">{base("errors.forbidden")}</p>
      ) : list.isPending ? (
        <Loading label={base("services.loading")} />
      ) : list.isError ? (
        <ErrorState
          title={t("loadFailed")}
          detail={base(errorKey(list.error))}
          retryLabel={t("retry")}
          onRetry={() => void list.refetch()}
        />
      ) : entries.length === 0 ? (
        <EmptyState title={t("empty")} detail={t("emptyDetail")} />
      ) : (
        <ul className="space-y-2">
          {entries.map((entry) => (
            <li
              key={entry.id}
              className="space-y-2 rounded-xl border border-line bg-surface p-4"
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <p className="text-lg font-semibold">
                  {canReadPatient ? (
                    <a
                      className="inline-flex min-h-11 items-center underline decoration-field underline-offset-4"
                      href={`/reception/patients/${entry.patientId}`}
                    >
                      {entry.patientName}
                    </a>
                  ) : (
                    entry.patientName
                  )}
                </p>
                <Tag tone={STATUS_TONE[entry.status]}>{t(entry.status)}</Tag>
              </div>
              <p className="text-muted">
                {[
                  service.get(entry.serviceId),
                  provider.get(entry.providerId),
                  branch.get(entry.branchId),
                ]
                  .filter((part) => part !== undefined)
                  .join(" · ")}
              </p>
              <p>
                {t("from")}{" "}
                <LocalDate
                  locale={locale}
                  value={entry.dateFrom}
                  format="calendar"
                />{" "}
                {t("to")}{" "}
                <LocalDate
                  locale={locale}
                  value={entry.dateTo}
                  format="calendar"
                />
              </p>
              {entry.offer === null ? (
                <p className="text-sm text-muted">{t("noOffer")}</p>
              ) : (
                <dl className="grid gap-x-4 gap-y-1 border-t border-line pt-2 sm:grid-cols-[auto_1fr]">
                  <dt className="text-muted">{t("offeredTime")}</dt>
                  <dd>
                    <LocalDate
                      locale={locale}
                      value={entry.offer.startsAt}
                      format="dateTime"
                    />{" "}
                    <Tag>{t(`offer_${entry.offer.status}`)}</Tag>
                  </dd>
                  <dt className="text-muted">{t("offerEnds")}</dt>
                  <dd>
                    <LocalDate
                      locale={locale}
                      value={entry.offer.expiresAt}
                      format="dateTime"
                    />
                  </dd>
                  <dt className="text-muted">{t("message")}</dt>
                  <dd>{t(`send_${entry.offer.sendStatus}`)}</dd>
                </dl>
              )}
              {entry.offer?.sendStatus === "failed" &&
              entry.status === "offered" ? (
                <CallPatient
                  locale={locale}
                  clinicId={clinicId}
                  patientId={entry.patientId}
                  canReadPatient={canReadPatient}
                />
              ) : null}
              {canWrite &&
              (entry.status === "waiting" || entry.status === "offered") ? (
                <Button
                  variant="secondary"
                  data-remove={entry.id}
                  onClick={() => setRemoving(entry)}
                >
                  {t("remove")}
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}

      {total <= WAITLIST_PAGE_SIZE && page === 1 ? null : (
        <nav className="flex justify-between gap-2">
          <Button
            variant="secondary"
            disabled={page <= 1}
            onClick={() => setPage((current) => current - 1)}
          >
            {base("services.previous")}
          </Button>
          <Button
            variant="secondary"
            disabled={page * WAITLIST_PAGE_SIZE >= total}
            onClick={() => setPage((current) => current + 1)}
          >
            {base("services.next")}
          </Button>
        </nav>
      )}

      {removing === null ? null : (
        <Dialog
          open
          onOpenChange={() => {
            setRemoving(null)
            focusAfterClose(`[data-remove="${removing.id}"]`)
          }}
          title={t("removeTitle")}
          description={`${removing.patientName} · ${t("removeWarning")}`}
          closeLabel={t("keep")}
          focusClose
        >
          <ReviewGuard className="contents">
            <Button
              variant="danger"
              disabled={remove.isPending}
              onClick={() => remove.mutate(removing)}
            >
              {t("removeYes")}
            </Button>
          </ReviewGuard>
        </Dialog>
      )}
    </div>
  )
}
