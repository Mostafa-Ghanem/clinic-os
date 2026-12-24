import type { Locale, TranslationKey } from "@clinic-os/i18n"
import { direction, featureTranslator, translate } from "@clinic-os/i18n"
import type { Patient } from "@clinic-os/shared/patients"
import { hasPermission, type Role } from "@clinic-os/shared/permissions"
import {
  PREVISIT_DETAIL_FIELDS,
  type PrevisitForm,
  type PrevisitReview,
} from "@clinic-os/shared/previsit"
import { Button } from "@clinic-os/ui/controls"
import { Dialog } from "@clinic-os/ui/overlays"
import { ErrorState, Loading } from "@clinic-os/ui/states"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import { ApiError, formatCalendarDate } from "../../lib/client.ts"
import { ReviewGuard } from "../../lib/review-guard.tsx"
import { LocalDate } from "../../lib/text.tsx"
import { getPatient } from "../patients/api.ts"
import { focusAfterClose, focusHere } from "../scheduling/reception/focus.ts"
import { getPrevisitQueue, previsitQueueKey, reviewPrevisit } from "./api.ts"
import arMessages from "./ar.json" with { type: "json" }
import enMessages from "./en.json" with { type: "json" }

const previsitT = featureTranslator(arMessages, enMessages)
type Key = keyof typeof arMessages
type Field = (typeof PREVISIT_DETAIL_FIELDS)[number]

export type Comparison = {
  readonly field: Field
  // Display text; an empty string means nothing is on file.
  readonly current: string
  readonly submitted: string
  readonly same: boolean
}

function shown(
  locale: Locale,
  field: Field,
  value: Patient[Field] | undefined,
): string {
  if (value === null || value === undefined) return ""
  if (typeof value === "object") return `${value.name} · ${value.phoneE164}`
  if (field === "sex") {
    return value === "unknown" ? "" : previsitT(locale, value as Key)
  }
  return field === "birthDate" ? formatCalendarDate(value, locale) : value
}

// Only what the patient answered, beside what the file holds now.
export function compareDetails(
  locale: Locale,
  patient: Patient,
  details: NonNullable<PrevisitForm["details"]>,
): Comparison[] {
  return PREVISIT_DETAIL_FIELDS.flatMap((field) => {
    const submitted = shown(locale, field, details[field] as Patient[Field])
    if (submitted === "") return []
    const current = shown(locale, field, patient[field])
    return [{ field, current, submitted, same: current === submitted }]
  })
}

// Filling an empty field starts ticked; replacing a value never does.
export function initiallyTicked(rows: readonly Comparison[]): Field[] {
  return rows.filter((row) => row.current === "").map((row) => row.field)
}

const errorKey = (error: unknown): TranslationKey =>
  error instanceof ApiError ? error.messageKey : "errors.internal"

function Review({
  locale,
  clinicId,
  form,
  patient,
  onDone,
}: {
  readonly locale: Locale
  readonly clinicId: string
  readonly form: PrevisitForm
  readonly patient: Patient
  readonly onDone: () => void
}) {
  const queryClient = useQueryClient()
  const t = (key: Key) => previsitT(locale, key)
  const rows =
    form.details === null ? [] : compareDetails(locale, patient, form.details)
  const [ticked, setTicked] = useState<readonly Field[]>(() =>
    initiallyTicked(rows),
  )
  const [rejecting, setRejecting] = useState(false)

  const review = useMutation({
    mutationFn: (body: PrevisitReview) =>
      reviewPrevisit(clinicId, form.id, body),
    onSuccess: () => {
      onDone()
      void queryClient.invalidateQueries({ queryKey: ["patients", clinicId] })
    },
    onSettled: () =>
      queryClient.invalidateQueries({
        queryKey: previsitQueueKey(clinicId),
      }),
  })

  return (
    <div className="space-y-3">
      <ul className="space-y-2">
        {rows.map((row) => (
          <li key={row.field} className="rounded-lg border border-line p-3">
            <p className="font-semibold">{t(row.field)}</p>
            <dl className="grid gap-x-4 sm:grid-cols-2">
              <div>
                <dt className="text-sm text-muted">{t("onFile")}</dt>
                <dd dir="auto">{row.current || t("nothing")}</dd>
              </div>
              <div>
                <dt className="text-sm text-muted">{t("fromPatient")}</dt>
                <dd dir="auto">{row.submitted}</dd>
              </div>
            </dl>
            {row.same ? (
              <p className="text-sm text-muted">{t("noChange")}</p>
            ) : (
              <label className="flex min-h-11 items-center gap-3">
                <input
                  type="checkbox"
                  className="size-5 accent-pri"
                  checked={ticked.includes(row.field)}
                  onChange={(event) =>
                    setTicked((current) =>
                      event.target.checked
                        ? [...current, row.field]
                        : current.filter((field) => field !== row.field),
                    )
                  }
                />
                {t("take")}
              </label>
            )}
          </li>
        ))}
      </ul>
      <p className="rounded-lg bg-sunken px-4 py-2">{t("medicalForDoctor")}</p>
      {review.isError ? (
        <p role="alert" className="text-danger">
          {translate(locale, errorKey(review.error))}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button
          disabled={review.isPending}
          onClick={() =>
            review.mutate({ decision: "accept", fields: [...ticked] })
          }
        >
          {t("save")}
        </Button>
        {rejecting ? (
          <ReviewGuard className="flex flex-wrap gap-3">
            <Button
              key="keep"
              ref={focusHere}
              variant="secondary"
              onClick={() => setRejecting(false)}
            >
              {t("rejectNo")}
            </Button>
            <Button
              key="reject-yes"
              variant="danger"
              disabled={review.isPending}
              onClick={() => review.mutate({ decision: "reject" })}
            >
              {t("rejectYes")}
            </Button>
          </ReviewGuard>
        ) : (
          <Button variant="secondary" onClick={() => setRejecting(true)}>
            {t("reject")}
          </Button>
        )}
      </div>
    </div>
  )
}

function QueueRow({
  locale,
  clinicId,
  form,
  canReview,
}: {
  readonly locale: Locale
  readonly clinicId: string
  readonly form: PrevisitForm
  readonly canReview: boolean
}) {
  const t = (key: Key) => previsitT(locale, key)
  const [open, setOpen] = useState(false)
  const patient = useQuery({
    queryKey: ["patients", clinicId, "previsit", form.patientId],
    queryFn: ({ signal }) => getPatient(clinicId, form.patientId, signal),
  })
  const name = patient.data?.fullName

  return (
    <li className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-surface p-3">
      <div>
        <p className="font-semibold">
          {name ??
            (patient.isError
              ? translate(locale, errorKey(patient.error))
              : translate(locale, "services.loading"))}
        </p>
        {form.submittedAt === null ? null : (
          <p className="text-sm text-muted">
            {t("sentAt")}{" "}
            <LocalDate
              locale={locale}
              value={form.submittedAt}
              format="dateTime"
            />
          </p>
        )}
      </div>
      {patient.isError ? (
        <Button variant="secondary" onClick={() => void patient.refetch()}>
          {t("retry")}
        </Button>
      ) : canReview && patient.data !== undefined ? (
        <Dialog
          open={open}
          onOpenChange={setOpen}
          title={t("reviewTitle")}
          description={patient.data.fullName}
          closeLabel={translate(locale, "ui.close")}
          trigger={<Button variant="secondary">{t("review")}</Button>}
        >
          <Review
            locale={locale}
            clinicId={clinicId}
            form={form}
            patient={patient.data}
            onDone={() => {
              setOpen(false)
              // The row leaves the queue, taking its button with it.
              focusAfterClose("[data-page-title]")
            }}
          />
        </Dialog>
      ) : null}
    </li>
  )
}

// Forms patients have sent and nobody has checked yet. Nothing when empty.
export function PrevisitQueuePanel({
  locale,
  clinicId,
  staffRole,
}: {
  readonly locale: Locale
  readonly clinicId: string
  readonly staffRole: Role
}) {
  const t = (key: Key) => previsitT(locale, key)
  const canRead = hasPermission(staffRole, "patients:read")
  const queue = useQuery({
    queryKey: previsitQueueKey(clinicId),
    queryFn: ({ signal }) => getPrevisitQueue(clinicId, signal),
    enabled: canRead,
    refetchInterval: 60_000,
  })

  if (!canRead) return null
  if (queue.isError) {
    return (
      <ErrorState
        title={t("queueFailed")}
        detail={translate(locale, errorKey(queue.error))}
        retryLabel={t("retry")}
        onRetry={() => void queue.refetch()}
      />
    )
  }
  if (queue.isPending) return <Loading label={t("queueLoading")} rows={0} />
  if (queue.data.data.length === 0) return null

  return (
    <section
      lang={locale}
      dir={direction(locale)}
      aria-labelledby="previsit-queue"
      className="mb-4 space-y-3 rounded-xl border border-line bg-pri-soft p-4 text-start"
    >
      <h2 id="previsit-queue" className="text-xl font-semibold">
        {t("queueTitle")} ({queue.data.total})
      </h2>
      <ul className="space-y-2">
        {queue.data.data.map((form) => (
          <QueueRow
            key={form.id}
            locale={locale}
            clinicId={clinicId}
            form={form}
            canReview={hasPermission(staffRole, "patients:write")}
          />
        ))}
      </ul>
    </section>
  )
}
