import type { Locale, TranslationKey } from "@clinic-os/i18n"
import { direction, featureTranslator, translate } from "@clinic-os/i18n"
import {
  ALLERGY_SEVERITIES,
  type Allergy,
  type AllergyCreate,
  type AllergySeverity,
  type AllergyStatusValue,
  allergyCreateSchema,
  allergySchema,
  type Condition,
  type ConditionCreate,
  conditionCreateSchema,
  conditionSchema,
  type Health,
  healthSchema,
} from "@clinic-os/shared/patient-records"
import { hasPermission } from "@clinic-os/shared/permissions"
import { Button, Input, Select } from "@clinic-os/ui/controls"
import {
  type QueryClient,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query"
import { type FormEvent, useState } from "react"
import type { StaffMembership } from "../../clinic-session.tsx"
import {
  ApiError,
  apiRequest,
  formatCalendarDate,
  type ResponseSchema,
} from "../../lib/client.ts"
import { FailureNotice } from "./form.tsx"
import arMessages from "./health/ar.json" with { type: "json" }
import enMessages from "./health/en.json" with { type: "json" }

const healthT = featureTranslator(arMessages, enMessages)
export type HealthKey = keyof typeof arMessages

function dataEnvelope<T>(schema: ResponseSchema<T>): ResponseSchema<T> {
  return {
    parse(input: unknown): T {
      if (
        typeof input !== "object" ||
        input === null ||
        Object.keys(input).length !== 1 ||
        !("data" in input)
      ) {
        throw new TypeError("Invalid health envelope")
      }
      return schema.parse(input.data)
    },
  }
}

const healthEnvelope = dataEnvelope(healthSchema)
const allergyEnvelope = dataEnvelope(allergySchema)
const conditionEnvelope = dataEnvelope(conditionSchema)

export function healthKey(clinicId: string, patientId: string) {
  return ["health", clinicId, patientId] as const
}

type HealthReader = Pick<StaffMembership, "clinicId" | "role"> & {
  readonly clinicName?: string
}

export function canReadHealth(
  membership: HealthReader | null,
  clinicId: string,
): boolean {
  return (
    membership !== null &&
    membership.clinicId === clinicId &&
    hasPermission(membership.role, "medical:read")
  )
}

export function canWriteHealth(
  membership: StaffMembership | null,
  clinicId: string,
): boolean {
  return (
    canReadHealth(membership, clinicId) &&
    membership !== null &&
    hasPermission(membership.role, "medical:write")
  )
}

function patientBasePath(clinicId: string, patientId: string): string {
  return `/v1/clinics/${encodeURIComponent(clinicId)}/patients/${encodeURIComponent(patientId)}`
}

export function getPatientHealth(
  clinicId: string,
  patientId: string,
  signal?: AbortSignal,
): Promise<Health> {
  return apiRequest(
    `${patientBasePath(clinicId, patientId)}/health`,
    healthEnvelope,
    { signal },
  )
}

export function createAllergy(
  clinicId: string,
  patientId: string,
  input: AllergyCreate,
): Promise<Allergy> {
  return apiRequest(
    `${patientBasePath(clinicId, patientId)}/allergies`,
    allergyEnvelope,
    { method: "POST", body: input },
  )
}

export function deleteAllergy(
  clinicId: string,
  patientId: string,
  allergyId: string,
): Promise<undefined> {
  return apiRequest(
    `${patientBasePath(clinicId, patientId)}/allergies/${encodeURIComponent(allergyId)}`,
    null,
    { method: "DELETE" },
  )
}

export function setAllergyStatus(
  clinicId: string,
  patientId: string,
  status: "none_known" | "unknown",
): Promise<Health> {
  return apiRequest(
    `${patientBasePath(clinicId, patientId)}/allergy-status`,
    healthEnvelope,
    { method: "PUT", body: { status } },
  )
}

export function createCondition(
  clinicId: string,
  patientId: string,
  input: ConditionCreate,
): Promise<Condition> {
  return apiRequest(
    `${patientBasePath(clinicId, patientId)}/conditions`,
    conditionEnvelope,
    { method: "POST", body: input },
  )
}

export function resolveCondition(
  clinicId: string,
  patientId: string,
  conditionId: string,
): Promise<Condition> {
  return apiRequest(
    `${patientBasePath(clinicId, patientId)}/conditions/${encodeURIComponent(conditionId)}`,
    conditionEnvelope,
    { method: "PATCH", body: { status: "resolved" } },
  )
}

export function deleteCondition(
  clinicId: string,
  patientId: string,
  conditionId: string,
): Promise<undefined> {
  return apiRequest(
    `${patientBasePath(clinicId, patientId)}/conditions/${encodeURIComponent(conditionId)}`,
    null,
    { method: "DELETE" },
  )
}

export async function invalidatePatientHealth(
  client: QueryClient,
  clinicId: string,
  patientId: string,
): Promise<void> {
  await Promise.all([
    client.invalidateQueries({ queryKey: healthKey(clinicId, patientId) }),
    client.invalidateQueries({
      queryKey: ["prescriptions", clinicId, patientId],
    }),
  ])
}

const SEVERITY_ORDER: Readonly<Record<AllergySeverity, number>> = {
  severe: 0,
  moderate: 1,
  mild: 2,
  unknown: 3,
}

export function sortAllergiesSevereFirst(
  allergies: readonly Allergy[],
): Allergy[] {
  return [...allergies].sort(
    (a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity],
  )
}

function severityLabelKey(severity: AllergySeverity): HealthKey {
  return severity === "unknown" ? "unknownSeverity" : severity
}

function statusLabelKey(status: AllergyStatusValue): HealthKey {
  if (status === "none_known") return "none"
  if (status === "recorded") return "allergies"
  return "notAsked"
}

function errorKey(error: unknown): TranslationKey {
  return error instanceof ApiError ? error.messageKey : "errors.internal"
}

export type AllergyBannerProps = {
  readonly clinicId: string
  readonly patientId: string
  readonly locale: Locale
  readonly membership?: HealthReader | null | undefined
}

export function AllergyBanner({
  clinicId,
  patientId,
  locale,
  membership,
}: AllergyBannerProps) {
  const allowed =
    membership === undefined ? true : canReadHealth(membership, clinicId)
  const t = (key: HealthKey) => healthT(locale, key)
  const base = (key: TranslationKey) => translate(locale, key)

  const query = useQuery({
    queryKey: healthKey(clinicId, patientId),
    queryFn: ({ signal }) => getPatientHealth(clinicId, patientId, signal),
    enabled: allowed,
  })

  // Silence could be read as "no allergies", so a role without access is told so.
  if (!allowed) {
    return (
      <p
        role="note"
        lang={locale}
        dir={direction(locale)}
        className="rounded-md border border-slate-300 bg-slate-50 p-3 text-start text-sm text-slate-900"
      >
        {t("restricted")}
      </p>
    )
  }

  if (query.isPending) {
    return (
      <div
        role="status"
        lang={locale}
        dir={direction(locale)}
        className="rounded-md border border-slate-300 bg-slate-50 p-3 text-start text-sm text-slate-900"
      >
        {base("services.loading")}
      </div>
    )
  }

  if (query.isError) {
    return (
      <div
        role="alert"
        lang={locale}
        dir={direction(locale)}
        className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-red-300 bg-red-50 p-3 text-start text-sm text-red-900"
      >
        <span>{t("loadFailed")}</span>
        <Button variant="secondary" onClick={() => void query.refetch()}>
          {t("retry")}
        </Button>
      </div>
    )
  }

  const health = query.data
  if (health.allergyStatus === "none_known") {
    return (
      <div
        role="status"
        lang={locale}
        dir={direction(locale)}
        className="rounded-md border border-emerald-300 bg-emerald-50 p-3 text-start text-sm font-medium text-emerald-950"
      >
        {t("none")}
      </div>
    )
  }

  if (health.allergyStatus === "unknown") {
    return (
      <div
        role="status"
        lang={locale}
        dir={direction(locale)}
        className="rounded-md border border-amber-300 bg-amber-50 p-3 text-start text-sm font-medium text-amber-950"
      >
        {t("notAsked")}
      </div>
    )
  }

  const sorted = sortAllergiesSevereFirst(health.allergies)
  return (
    <div
      role="alert"
      lang={locale}
      dir={direction(locale)}
      className="space-y-1 rounded-md border border-red-400 bg-red-50 p-3 text-start text-sm text-red-950"
    >
      <p className="font-semibold">{t("allergies")}</p>
      <ul className="list-disc ps-5">
        {sorted.map((item) => (
          <li key={item.id}>
            {item.substanceText} ({t(severityLabelKey(item.severity))})
          </li>
        ))}
      </ul>
    </div>
  )
}

export type PatientHealthProps = {
  readonly locale: Locale
  readonly clinicId: string
  readonly patientId: string
  readonly membership: StaffMembership | null
}

type ConfirmDelete =
  | { readonly kind: "allergy"; readonly id: string }
  | { readonly kind: "condition"; readonly id: string }
  | null

export function PatientHealth({
  locale,
  clinicId,
  patientId,
  membership,
}: PatientHealthProps) {
  const queryClient = useQueryClient()
  const canRead = canReadHealth(membership, clinicId)
  const canWrite = canWriteHealth(membership, clinicId)

  const [substance, setSubstance] = useState("")
  const [reaction, setReaction] = useState("")
  const [severity, setSeverity] = useState<AllergySeverity>("unknown")
  const [conditionText, setConditionText] = useState("")
  const [onsetDate, setOnsetDate] = useState("")
  const [confirmDelete, setConfirmDelete] = useState<ConfirmDelete>(null)
  const [formError, setFormError] = useState<TranslationKey | null>(null)

  const t = (key: HealthKey) => healthT(locale, key)
  const base = (key: TranslationKey) => translate(locale, key)

  const query = useQuery({
    queryKey: healthKey(clinicId, patientId),
    queryFn: ({ signal }) => getPatientHealth(clinicId, patientId, signal),
    enabled: canRead,
  })

  function onSuccess() {
    setFormError(null)
    return invalidatePatientHealth(queryClient, clinicId, patientId)
  }

  const addAllergy = useMutation({
    mutationFn: (input: AllergyCreate) =>
      createAllergy(clinicId, patientId, input),
    onSuccess: () => {
      setSubstance("")
      setReaction("")
      setSeverity("unknown")
      return onSuccess()
    },
    onError: (error) => setFormError(errorKey(error)),
  })

  const markNoneKnown = useMutation({
    mutationFn: () => setAllergyStatus(clinicId, patientId, "none_known"),
    onSuccess,
    onError: (error) => setFormError(errorKey(error)),
  })

  const removeAllergy = useMutation({
    mutationFn: (allergyId: string) =>
      deleteAllergy(clinicId, patientId, allergyId),
    onSuccess: () => {
      setConfirmDelete(null)
      return onSuccess()
    },
    onError: (error) => setFormError(errorKey(error)),
  })

  const addCondition = useMutation({
    mutationFn: (input: ConditionCreate) =>
      createCondition(clinicId, patientId, input),
    onSuccess: () => {
      setConditionText("")
      setOnsetDate("")
      return onSuccess()
    },
    onError: (error) => setFormError(errorKey(error)),
  })

  const markResolved = useMutation({
    mutationFn: (conditionId: string) =>
      resolveCondition(clinicId, patientId, conditionId),
    onSuccess,
    onError: (error) => setFormError(errorKey(error)),
  })

  const removeCondition = useMutation({
    mutationFn: (conditionId: string) =>
      deleteCondition(clinicId, patientId, conditionId),
    onSuccess: () => {
      setConfirmDelete(null)
      return onSuccess()
    },
    onError: (error) => setFormError(errorKey(error)),
  })

  if (!canRead) {
    return (
      <div dir={direction(locale)} lang={locale} className="p-6 text-start">
        <p role="alert">{base("errors.forbidden")}</p>
      </div>
    )
  }

  if (query.isPending) {
    return (
      <div dir={direction(locale)} lang={locale} className="p-6 text-start">
        <p role="status">{base("services.loading")}</p>
      </div>
    )
  }

  if (query.isError) {
    return (
      <div dir={direction(locale)} lang={locale} className="p-6 text-start">
        <FailureNotice
          locale={locale}
          messageKey={errorKey(query.error)}
          onRetry={() => void query.refetch()}
        />
      </div>
    )
  }

  const health = query.data
  const allergies = sortAllergiesSevereFirst(health.allergies)

  function submitAllergy(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const parsed = allergyCreateSchema.safeParse({
      substanceText: substance,
      reaction: reaction.trim() === "" ? null : reaction,
      severity,
    })
    if (!parsed.success) {
      setFormError("errors.validation")
      return
    }
    setFormError(null)
    addAllergy.mutate(parsed.data)
  }

  function submitCondition(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const parsed = conditionCreateSchema.safeParse({
      text: conditionText,
      onsetDate: onsetDate.trim() === "" ? null : onsetDate,
    })
    if (!parsed.success) {
      setFormError("errors.validation")
      return
    }
    setFormError(null)
    addCondition.mutate(parsed.data)
  }

  return (
    <div className="space-y-6 text-start" lang={locale} dir={direction(locale)}>
      <h2 className="text-xl font-semibold text-slate-900">{t("title")}</h2>

      {formError === null ? null : (
        <p role="alert" className="text-sm text-red-700">
          {base(formError)}
        </p>
      )}

      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-lg font-medium text-slate-900">
            {t("allergies")} — {t(statusLabelKey(health.allergyStatus))}
          </h3>
          {canWrite && allergies.length === 0 ? (
            <Button
              variant="secondary"
              disabled={markNoneKnown.isPending}
              onClick={() => markNoneKnown.mutate()}
            >
              {t("none")}
            </Button>
          ) : null}
        </div>

        {allergies.length === 0 ? (
          <p role="status">{t(statusLabelKey(health.allergyStatus))}</p>
        ) : (
          <ul className="space-y-2">
            {allergies.map((item) => (
              <li
                key={item.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-slate-200 p-3 text-sm"
              >
                <div>
                  <p className="font-medium text-slate-900">
                    {item.substanceText} ({t(severityLabelKey(item.severity))})
                  </p>
                  {item.reaction === null ? null : (
                    <p className="text-slate-700">
                      {t("reaction")}: {item.reaction}
                    </p>
                  )}
                </div>
                {canWrite ? (
                  confirmDelete?.kind === "allergy" &&
                  confirmDelete.id === item.id ? (
                    <div className="flex gap-2">
                      <Button
                        variant="danger"
                        disabled={removeAllergy.isPending}
                        onClick={() => removeAllergy.mutate(item.id)}
                      >
                        {t("removeError")}
                      </Button>
                      <Button
                        variant="secondary"
                        onClick={() => setConfirmDelete(null)}
                      >
                        {base("services.cancel")}
                      </Button>
                    </div>
                  ) : (
                    <Button
                      variant="secondary"
                      onClick={() =>
                        setConfirmDelete({ kind: "allergy", id: item.id })
                      }
                    >
                      {t("removeError")}
                    </Button>
                  )
                ) : null}
              </li>
            ))}
          </ul>
        )}

        {canWrite ? (
          <form
            onSubmit={submitAllergy}
            className="grid gap-3 rounded-md border border-slate-200 p-4 sm:grid-cols-3"
          >
            <Input
              name="substance"
              label={t("substance")}
              value={substance}
              onChange={(event) => setSubstance(event.target.value)}
            />
            <Input
              name="reaction"
              label={t("reaction")}
              value={reaction}
              onChange={(event) => setReaction(event.target.value)}
            />
            <Select
              name="severity"
              label={t("severity")}
              value={severity}
              options={ALLERGY_SEVERITIES.map((value) => ({
                value,
                label: t(severityLabelKey(value)),
              }))}
              onChange={(event) =>
                setSeverity(event.target.value as AllergySeverity)
              }
            />
            <div className="sm:col-span-3">
              <Button type="submit" disabled={addAllergy.isPending}>
                {t("addAllergy")}
              </Button>
            </div>
          </form>
        ) : null}
      </section>

      <section className="space-y-4">
        <h3 className="text-lg font-medium text-slate-900">
          {t("conditions")}
        </h3>

        {health.conditions.length === 0 ? (
          <p role="status">{base("ui.noRows")}</p>
        ) : (
          <ul className="space-y-2">
            {health.conditions.map((item) => (
              <li
                key={item.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-slate-200 p-3 text-sm"
              >
                <div>
                  <p className="font-medium text-slate-900">
                    {item.text} ({t(item.status)})
                  </p>
                  {item.onsetDate === null ? null : (
                    <p className="text-slate-700">
                      {t("onset")}: {formatCalendarDate(item.onsetDate, locale)}
                    </p>
                  )}
                </div>
                {canWrite ? (
                  <div className="flex flex-wrap gap-2">
                    {item.status === "active" ? (
                      <Button
                        variant="secondary"
                        disabled={markResolved.isPending}
                        onClick={() => markResolved.mutate(item.id)}
                      >
                        {t("resolved")}
                      </Button>
                    ) : null}
                    {confirmDelete?.kind === "condition" &&
                    confirmDelete.id === item.id ? (
                      <>
                        <Button
                          variant="danger"
                          disabled={removeCondition.isPending}
                          onClick={() => removeCondition.mutate(item.id)}
                        >
                          {t("removeError")}
                        </Button>
                        <Button
                          variant="secondary"
                          onClick={() => setConfirmDelete(null)}
                        >
                          {base("services.cancel")}
                        </Button>
                      </>
                    ) : (
                      <Button
                        variant="secondary"
                        onClick={() =>
                          setConfirmDelete({ kind: "condition", id: item.id })
                        }
                      >
                        {t("removeError")}
                      </Button>
                    )}
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        )}

        {canWrite ? (
          <form
            onSubmit={submitCondition}
            className="grid gap-3 rounded-md border border-slate-200 p-4 sm:grid-cols-2"
          >
            <Input
              name="condition"
              label={t("condition")}
              value={conditionText}
              onChange={(event) => setConditionText(event.target.value)}
            />
            <Input
              type="date"
              dir="ltr"
              name="onsetDate"
              label={t("onset")}
              value={onsetDate}
              onChange={(event) => setOnsetDate(event.target.value)}
            />
            <div className="sm:col-span-2">
              <Button type="submit" disabled={addCondition.isPending}>
                {t("addCondition")}
              </Button>
            </div>
          </form>
        ) : null}
      </section>
    </div>
  )
}
