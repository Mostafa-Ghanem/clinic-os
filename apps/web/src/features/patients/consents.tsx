import type { Locale, TranslationKey } from "@clinic-os/i18n"
import { direction, featureTranslator, translate } from "@clinic-os/i18n"
import {
  type ClinicProfile,
  clinicProfileSchema,
} from "@clinic-os/shared/administration"
import { cairoDate } from "@clinic-os/shared/free-slots"
import {
  CONSENT_ITEM_KEYS,
  type Consent,
  type ConsentCreate,
  type ConsentItemKey,
  consentCreateSchema,
  consentSchema,
} from "@clinic-os/shared/patient-records"
import { hasPermission } from "@clinic-os/shared/permissions"
import { Button, Input } from "@clinic-os/ui/controls"
import { Loading } from "@clinic-os/ui/states"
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
  formatCairoDateTime,
  type ResponseSchema,
} from "../../lib/client.ts"
import { accessLost, StaleNotice } from "../../lib/stale-notice.tsx"
import { getPatient } from "./api.ts"
import arMessages from "./consents/ar.json" with { type: "json" }
import enMessages from "./consents/en.json" with { type: "json" }
import { type PatientShell, patientDetailKey } from "./file.tsx"
import { FailureNotice } from "./form.tsx"

const consentT = featureTranslator(arMessages, enMessages)
export type ConsentKey = keyof typeof arMessages

export type ConsentList = {
  readonly data: readonly Consent[]
  readonly page: number
  readonly pageSize: number
  readonly total: number
}

const consentListSchema: ResponseSchema<ConsentList> = {
  parse(input: unknown): ConsentList {
    if (typeof input !== "object" || input === null || Array.isArray(input)) {
      throw new TypeError("Invalid consent list")
    }
    const obj = input as Record<string, unknown>
    if (
      !Array.isArray(obj.data) ||
      typeof obj.page !== "number" ||
      !Number.isInteger(obj.page) ||
      obj.page < 1 ||
      typeof obj.pageSize !== "number" ||
      !Number.isInteger(obj.pageSize) ||
      obj.pageSize < 1 ||
      typeof obj.total !== "number" ||
      !Number.isInteger(obj.total) ||
      obj.total < 0
    ) {
      throw new TypeError("Invalid consent list")
    }
    return {
      data: obj.data.map((item) => consentSchema.parse(item)),
      page: obj.page,
      pageSize: obj.pageSize,
      total: obj.total,
    }
  },
}

function dataEnvelope<T>(schema: ResponseSchema<T>): ResponseSchema<T> {
  return {
    parse(input: unknown): T {
      if (
        typeof input !== "object" ||
        input === null ||
        Object.keys(input).length !== 1 ||
        !("data" in input)
      ) {
        throw new TypeError("Invalid consent envelope")
      }
      return schema.parse(input.data)
    },
  }
}

const consentEnvelope = dataEnvelope(consentSchema)

const profileEnvelope: ResponseSchema<ClinicProfile> = {
  parse(input: unknown): ClinicProfile {
    if (
      typeof input === "object" &&
      input !== null &&
      "data" in input &&
      Object.keys(input).length === 1
    ) {
      return clinicProfileSchema.parse(input.data)
    }
    return clinicProfileSchema.parse(input)
  },
}

export type GuardianRequirement = "unknown" | "minor" | "adult"

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
}

// Compares the Cairo Gregorian calendar date at `now` against birthDate.
// Feb 29 reaches its anniversary on Mar 1 in non-leap years.
export function needsGuardian(
  birthDate: string | null,
  now: string,
): GuardianRequirement {
  if (birthDate === null) return "unknown"
  const today = cairoDate(now)
  const [ny, nm, nd] = today.split("-").map(Number)
  const [by, bm, bd] = birthDate.split("-").map(Number)
  if (
    ny === undefined ||
    nm === undefined ||
    nd === undefined ||
    by === undefined ||
    bm === undefined ||
    bd === undefined
  ) {
    return "unknown"
  }
  const annivMonth = bm === 2 && bd === 29 && !isLeapYear(ny) ? 3 : bm
  const annivDay = bm === 2 && bd === 29 && !isLeapYear(ny) ? 1 : bd
  let age = ny - by
  if (nm < annivMonth || (nm === annivMonth && nd < annivDay)) {
    age -= 1
  }
  return age < 18 ? "minor" : "adult"
}

export function canReadConsents(
  membership: StaffMembership | null,
  clinicId: string,
): boolean {
  return (
    membership !== null &&
    membership.clinicId === clinicId &&
    hasPermission(membership.role, "medical:read")
  )
}

export function canWriteConsents(
  membership: StaffMembership | null,
  clinicId: string,
): boolean {
  return (
    canReadConsents(membership, clinicId) &&
    membership !== null &&
    hasPermission(membership.role, "medical:write")
  )
}

// Matches the server default page size, so the pager and the request agree.
export const CONSENTS_PAGE_SIZE = 20

export function consentHasNextPage(page: number, total: number): boolean {
  return page * CONSENTS_PAGE_SIZE < total
}

// The page is part of the key; invalidation by prefix still clears every page.
export function consentListKey(clinicId: string, patientId: string, page = 1) {
  return ["patients", clinicId, "consents", patientId, page] as const
}

export function consentDetailKey(
  clinicId: string,
  patientId: string,
  consentId: string,
) {
  return ["patients", clinicId, "consents", patientId, consentId] as const
}

export function consentPrintHref(
  shell: PatientShell,
  patientId: string,
  consentId: string,
): string {
  return `/${shell}/patients/${encodeURIComponent(patientId)}/consents/${encodeURIComponent(consentId)}/print`
}

function consentsPath(clinicId: string, patientId: string): string {
  return `/v1/clinics/${encodeURIComponent(clinicId)}/patients/${encodeURIComponent(patientId)}/consents`
}

export function listConsents(
  clinicId: string,
  patientId: string,
  page: number,
  signal?: AbortSignal,
): Promise<ConsentList> {
  const params = new URLSearchParams({
    page: String(page),
    pageSize: String(CONSENTS_PAGE_SIZE),
  })
  return apiRequest(
    `${consentsPath(clinicId, patientId)}?${params.toString()}`,
    consentListSchema,
    { signal },
  )
}

export function getConsent(
  clinicId: string,
  patientId: string,
  consentId: string,
  signal?: AbortSignal,
): Promise<Consent> {
  return apiRequest(
    `${consentsPath(clinicId, patientId)}/${encodeURIComponent(consentId)}`,
    consentEnvelope,
    { signal },
  )
}

export function createConsent(
  clinicId: string,
  patientId: string,
  input: ConsentCreate,
): Promise<Consent> {
  return apiRequest(consentsPath(clinicId, patientId), consentEnvelope, {
    method: "POST",
    body: input,
  })
}

export function getClinicProfile(
  clinicId: string,
  signal?: AbortSignal,
): Promise<ClinicProfile> {
  return apiRequest(
    `/v1/clinics/${encodeURIComponent(clinicId)}/profile`,
    profileEnvelope,
    { signal },
  )
}

export function invalidateConsentList(
  client: QueryClient,
  clinicId: string,
  patientId: string,
): Promise<void> {
  return client.invalidateQueries({
    queryKey: consentListKey(clinicId, patientId),
  })
}

export type ConsentChoices = Readonly<Record<ConsentItemKey, boolean | null>>

export function emptyConsentChoices(): ConsentChoices {
  return {
    care: null,
    records: null,
    contact: null,
    attachments: null,
    acknowledgment: null,
  }
}

export function buildConsentPayload(
  choices: ConsentChoices,
  guardianReq: GuardianRequirement,
  guardianName: string,
): ConsentCreate | null {
  if (guardianReq === "unknown") return null
  const items: Array<{ key: ConsentItemKey; accepted: boolean }> = []
  for (const key of CONSENT_ITEM_KEYS) {
    const val = choices[key]
    if (val === null) return null
    items.push({ key, accepted: val })
  }
  const trimmedGuardian = guardianReq === "minor" ? guardianName.trim() : null
  if (guardianReq === "minor" && trimmedGuardian === "") return null
  const parsed = consentCreateSchema.safeParse({
    version: 1,
    items,
    guardianName: trimmedGuardian,
  })
  return parsed.success ? parsed.data : null
}

function errorKey(error: unknown): TranslationKey {
  return error instanceof ApiError ? error.messageKey : "errors.internal"
}

export type ConsentPageProps = {
  readonly locale: Locale
  readonly shell: PatientShell
  readonly clinicId: string
  readonly patientId: string
  readonly membership: StaffMembership | null
  readonly now: string
}

export function ConsentPage({
  locale,
  shell,
  clinicId,
  patientId,
  membership,
  now,
}: ConsentPageProps) {
  const queryClient = useQueryClient()
  const canRead = canReadConsents(membership, clinicId)
  const canWrite = canWriteConsents(membership, clinicId)
  const [choices, setChoices] = useState<ConsentChoices>(emptyConsentChoices)
  const [guardianName, setGuardianName] = useState("")
  const [validationError, setValidationError] = useState(false)
  const [savedConsentId, setSavedConsentId] = useState<string | null>(null)
  const [page, setPage] = useState(1)
  const [trackedTarget, setTrackedTarget] = useState(`${clinicId}:${patientId}`)
  const targetKey = `${clinicId}:${patientId}`
  if (trackedTarget !== targetKey) {
    setTrackedTarget(targetKey)
    setChoices(emptyConsentChoices())
    setGuardianName("")
    setValidationError(false)
    setSavedConsentId(null)
    setPage(1)
  }

  const t = (key: ConsentKey) => consentT(locale, key)
  const base = (key: TranslationKey) => translate(locale, key)

  const patientQuery = useQuery({
    queryKey: patientDetailKey(clinicId, patientId),
    queryFn: ({ signal }) => getPatient(clinicId, patientId, signal),
    enabled: canRead,
  })

  const listQuery = useQuery({
    queryKey: consentListKey(clinicId, patientId, page),
    queryFn: ({ signal }) => listConsents(clinicId, patientId, page, signal),
    enabled: canRead,
  })

  const create = useMutation({
    mutationFn: (input: ConsentCreate) =>
      createConsent(clinicId, patientId, input),
    onSuccess: (created) => {
      setSavedConsentId(created.id)
      setValidationError(false)
      return invalidateConsentList(queryClient, clinicId, patientId)
    },
  })

  if (!canRead) {
    return (
      <div dir={direction(locale)} lang={locale} className="p-6 text-start">
        <p role="alert">{base("errors.forbidden")}</p>
      </div>
    )
  }

  if (patientQuery.isPending || listQuery.isPending) {
    return (
      <div dir={direction(locale)} lang={locale} className="p-6 text-start">
        <Loading label={base("services.loading")} />
      </div>
    )
  }

  if (
    patientQuery.isError &&
    (patientQuery.data === undefined || accessLost(patientQuery.error))
  ) {
    return (
      <div dir={direction(locale)} lang={locale} className="p-6 text-start">
        <FailureNotice
          locale={locale}
          messageKey={errorKey(patientQuery.error)}
          onRetry={() => void patientQuery.refetch()}
        />
      </div>
    )
  }

  if (
    listQuery.isError &&
    (listQuery.data === undefined || accessLost(listQuery.error))
  ) {
    return (
      <div dir={direction(locale)} lang={locale} className="p-6 text-start">
        <FailureNotice
          locale={locale}
          messageKey={errorKey(listQuery.error)}
          onRetry={() => void listQuery.refetch()}
        />
      </div>
    )
  }

  const patient = patientQuery.data
  const records = listQuery.data.data
  const guardianReq = needsGuardian(patient.birthDate, now)

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (create.isPending) return
    const payload = buildConsentPayload(choices, guardianReq, guardianName)
    if (payload === null) {
      setValidationError(true)
      return
    }
    setValidationError(false)
    create.mutate(payload)
  }

  return (
    <div className="space-y-6 text-start" lang={locale} dir={direction(locale)}>
      <div className="rounded-lg bg-warn-soft px-3 py-2 text-sm font-semibold text-warn">
        {t("synthetic")}
      </div>

      <h2 className="text-lg font-semibold text-ink">{t("title")}</h2>
      {patientQuery.isError || listQuery.isError ? (
        <StaleNotice
          locale={locale}
          onRetry={() => {
            void patientQuery.refetch()
            void listQuery.refetch()
          }}
        />
      ) : null}

      {canWrite ? (
        guardianReq === "unknown" ? (
          <p role="alert" className="text-sm font-medium text-danger">
            {t("birthRequired")}
          </p>
        ) : (
          <form
            onSubmit={submit}
            className="space-y-4 rounded-xl border border-line bg-surface p-4"
          >
            <p className="text-sm text-muted">
              {t("version")}: <span dir="ltr">1</span>
            </p>
            {CONSENT_ITEM_KEYS.map((itemKey) => (
              <fieldset key={itemKey} className="space-y-2 border-0 p-0">
                <legend className="text-sm font-medium text-ink">
                  {t(itemKey)}
                </legend>
                <div className="flex gap-4">
                  <label className="inline-flex min-h-11 items-center gap-2 px-2">
                    <input
                      type="radio"
                      name={`consent-${itemKey}`}
                      value="yes"
                      checked={choices[itemKey] === true}
                      onChange={() =>
                        setChoices((prev) => ({ ...prev, [itemKey]: true }))
                      }
                    />
                    {t("yes")}
                  </label>
                  <label className="inline-flex min-h-11 items-center gap-2 px-2">
                    <input
                      type="radio"
                      name={`consent-${itemKey}`}
                      value="no"
                      checked={choices[itemKey] === false}
                      onChange={() =>
                        setChoices((prev) => ({ ...prev, [itemKey]: false }))
                      }
                    />
                    {t("no")}
                  </label>
                </div>
              </fieldset>
            ))}

            {guardianReq === "minor" ? (
              <Input
                name="guardianName"
                label={t("guardian")}
                value={guardianName}
                onChange={(event) => setGuardianName(event.target.value)}
              />
            ) : null}

            {validationError ? (
              <p role="alert" className="text-sm text-danger">
                {base("errors.validation")}
              </p>
            ) : null}
            {create.isError ? (
              <p role="alert" className="text-sm text-danger">
                {base(errorKey(create.error))}
              </p>
            ) : null}
            {savedConsentId !== null ? (
              <p role="status" className="text-sm">
                <a
                  className="inline-flex min-h-11 items-center font-semibold underline"
                  href={consentPrintHref(shell, patientId, savedConsentId)}
                >
                  {t("print")}
                </a>
              </p>
            ) : null}

            <Button type="submit" disabled={create.isPending}>
              {base("services.save")}
            </Button>
          </form>
        )
      ) : null}

      {records.length === 0 ? (
        <p role="status">{base("ui.noRows")}</p>
      ) : (
        <ul className="space-y-3">
          {records.map((record) => (
            <li
              key={record.id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-surface p-3 text-sm"
            >
              <div className="space-y-1">
                <p>
                  {t("version")} <span dir="ltr">{record.version}</span> —{" "}
                  {t("signedBy")}: {record.signedBy}
                </p>
                {record.guardianName === null ? null : (
                  <p>
                    {t("guardian")}: {record.guardianName}
                  </p>
                )}
                <p>
                  {t("signedAt")}:{" "}
                  <span dir="auto">
                    {formatCairoDateTime(record.signedAt, locale)}
                  </span>
                </p>
              </div>
              <a
                className="inline-flex min-h-11 items-center font-semibold underline"
                href={consentPrintHref(shell, patientId, record.id)}
              >
                {t("print")}
              </a>
            </li>
          ))}
        </ul>
      )}

      <nav className="flex items-center justify-between gap-2">
        <Button
          variant="secondary"
          disabled={page <= 1}
          onClick={() => setPage(page - 1)}
        >
          {base("services.previous")}
        </Button>
        <Button
          variant="secondary"
          disabled={!consentHasNextPage(page, listQuery.data.total)}
          onClick={() => setPage(page + 1)}
        >
          {base("services.next")}
        </Button>
      </nav>
    </div>
  )
}

export type ConsentPrintProps = {
  readonly locale: Locale
  readonly shell: PatientShell
  readonly clinicId: string
  readonly patientId: string
  readonly consentId: string
  readonly membership: StaffMembership | null
  readonly onPrint?: (() => void) | undefined
}

export function ConsentPrint({
  locale,
  shell,
  clinicId,
  patientId,
  consentId,
  membership,
  onPrint,
}: ConsentPrintProps) {
  const canRead = canReadConsents(membership, clinicId)
  const t = (key: ConsentKey) => consentT(locale, key)
  const base = (key: TranslationKey) => translate(locale, key)

  const consentQuery = useQuery({
    queryKey: consentDetailKey(clinicId, patientId, consentId),
    queryFn: ({ signal }) => getConsent(clinicId, patientId, consentId, signal),
    enabled: canRead,
  })

  const patientQuery = useQuery({
    queryKey: patientDetailKey(clinicId, patientId),
    queryFn: ({ signal }) => getPatient(clinicId, patientId, signal),
    enabled: canRead,
  })

  const profileQuery = useQuery({
    queryKey: ["clinic", clinicId, "profile"],
    queryFn: ({ signal }) => getClinicProfile(clinicId, signal),
    enabled: canRead,
  })

  if (!canRead) {
    return (
      <div dir={direction(locale)} lang={locale} className="p-6 text-start">
        <p role="alert">{base("errors.forbidden")}</p>
      </div>
    )
  }

  if (
    consentQuery.isPending ||
    patientQuery.isPending ||
    profileQuery.isPending
  ) {
    return (
      <div dir={direction(locale)} lang={locale} className="p-6 text-start">
        <Loading label={base("services.loading")} />
      </div>
    )
  }

  if (consentQuery.isError || patientQuery.isError || profileQuery.isError) {
    const firstError =
      consentQuery.error ?? patientQuery.error ?? profileQuery.error
    return (
      <div dir={direction(locale)} lang={locale} className="p-6 text-start">
        <FailureNotice
          locale={locale}
          messageKey={errorKey(firstError)}
          onRetry={() => {
            void consentQuery.refetch()
            void patientQuery.refetch()
            void profileQuery.refetch()
          }}
        />
      </div>
    )
  }

  const consent = consentQuery.data
  const patient = patientQuery.data
  const profile = profileQuery.data

  function triggerPrint() {
    if (onPrint !== undefined) {
      onPrint()
      return
    }
    window.print()
  }

  return (
    <div
      className="mx-auto max-w-3xl space-y-6 p-6 text-start"
      lang={locale}
      dir={direction(locale)}
    >
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <a
          className="inline-flex min-h-11 items-center font-semibold underline"
          href={`/${shell}/patients/${encodeURIComponent(patientId)}/consents`}
        >
          {t("title")}
        </a>
        <Button onClick={triggerPrint}>{t("print")}</Button>
      </div>

      <article className="space-y-4 rounded-xl border border-line bg-surface p-6">
        <div className="rounded-lg bg-warn-soft px-3 py-2 text-sm font-semibold text-warn">
          {t("synthetic")}
        </div>

        <header className="space-y-1 border-b border-line pb-4">
          <p className="text-sm text-muted">{profile.clinic.name}</p>
          <h1 className="text-2xl font-semibold text-ink">{t("title")}</h1>
          <p className="text-base font-medium text-ink">{patient.fullName}</p>
          <p className="text-sm text-muted">
            {t("version")}: <span dir="ltr">{consent.version}</span>
          </p>
        </header>

        <dl className="space-y-2">
          {consent.items.map((item) => (
            <div
              key={item.key}
              className="flex justify-between gap-4 border-b border-line py-2 text-sm"
            >
              <dt className="font-medium text-ink">{t(item.key)}</dt>
              <dd className="text-ink">{item.accepted ? t("yes") : t("no")}</dd>
            </div>
          ))}
        </dl>

        <footer className="space-y-1 pt-4 text-sm text-ink">
          <p>
            {t("signedBy")}: {consent.signedBy}
          </p>
          {consent.guardianName === null ? null : (
            <p>
              {t("guardian")}: {consent.guardianName}
            </p>
          )}
          <p>
            {t("signedAt")}:{" "}
            <span dir="auto">
              {formatCairoDateTime(consent.signedAt, locale)}
            </span>
          </p>
        </footer>
      </article>
    </div>
  )
}
