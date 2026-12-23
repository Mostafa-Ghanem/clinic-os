import type { Locale, TranslationKey } from "@clinic-os/i18n"
import { direction, featureTranslator, translate } from "@clinic-os/i18n"
import {
  type BloodGroup,
  type Patient,
  type PatientCreate,
  type PatientDuplicates,
  type PatientDuplicatesRequest,
  type PatientPatch,
  type PatientSex,
  patientCreateSchema,
} from "@clinic-os/shared/patients"
import { Button, Input, Select } from "@clinic-os/ui/controls"
import type { FormEvent } from "react"
import { useState } from "react"
import { ApiError, toAsciiDigits } from "../../lib/client.ts"
import { findPatientDuplicates } from "./api.ts"
import arMessages from "./ar.json" with { type: "json" }
import enMessages from "./en.json" with { type: "json" }

const patientT = featureTranslator(arMessages, enMessages)
export type PatientKey = keyof typeof arMessages

const BLOOD_GROUPS: readonly BloodGroup[] = [
  "A+",
  "A-",
  "B+",
  "B-",
  "AB+",
  "AB-",
  "O+",
  "O-",
]
const SEX_OPTIONS: ReadonlyArray<{
  readonly value: PatientSex
  readonly key: PatientKey
}> = [
  { value: "female", key: "female" },
  { value: "male", key: "male" },
  { value: "unknown", key: "unknown" },
]
// Egyptian local mobile: 01 followed by 0, 1, 2 or 5, then eight digits.
const LOCAL_MOBILE_PATTERN = /^01[0125][0-9]{8}$/

export type PatientFormValues = {
  readonly fullName: string
  readonly sex: string
  readonly birthDate: string
  readonly phone: string
  readonly nationalId: string
  readonly address: string
  readonly bloodGroup: string
  readonly emergencyName: string
  readonly emergencyPhone: string
}

export type PatientField =
  | "fullName"
  | "sex"
  | "birthDate"
  | "phone"
  | "nationalId"
  | "address"
  | "bloodGroup"
  | "emergency"

export type PatientSave =
  | { readonly mode: "create"; readonly input: PatientCreate }
  | { readonly mode: "edit"; readonly input: PatientPatch }

export type PatientSubmitOutcome =
  | { readonly status: "invalid"; readonly invalid: readonly PatientField[] }
  | { readonly status: "unchanged" }
  | {
      readonly status: "duplicates"
      readonly signature: string
      readonly matches: PatientDuplicates["data"]
    }
  | { readonly status: "saved" }
  | { readonly status: "failed"; readonly messageKey: TranslationKey }

export type PatientSubmitDeps = {
  // The signature of the payload the staff member confirmed, if any.
  readonly confirmed: string | null
  readonly findDuplicates: (
    request: PatientDuplicatesRequest,
  ) => Promise<PatientDuplicates>
  readonly save: (save: PatientSave) => Promise<unknown>
}

type BuildOutcome =
  | { readonly kind: "invalid"; readonly invalid: readonly PatientField[] }
  | { readonly kind: "unchanged" }
  | {
      readonly kind: "ok"
      readonly save: PatientSave
      readonly request: PatientDuplicatesRequest
      readonly signature: string
    }

const SCHEMA_FIELD: Readonly<Record<string, PatientField>> = {
  fullName: "fullName",
  sex: "sex",
  birthDate: "birthDate",
  phoneE164: "phone",
  nationalId: "nationalId",
  address: "address",
  bloodGroup: "bloodGroup",
  emergencyContact: "emergency",
}

// Blank text means null for optional fields. Digits are mapped to ASCII first.
function blankToNull(text: string): string | null {
  const trimmed = text.trim()
  return trimmed === "" ? null : trimmed
}

// Local mobiles become +20 canonical form. Other input passes through so the
// shared schema can reject it.
export function normalizeMobile(text: string): string | null {
  const ascii = toAsciiDigits(text).trim()
  if (ascii === "") return null
  return LOCAL_MOBILE_PATTERN.test(ascii) ? `+20${ascii.slice(1)}` : ascii
}

function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
}

function changedPatch(next: PatientCreate, current: Patient): PatientPatch {
  const patch: PatientPatch = {}
  if (next.fullName !== current.fullName) patch.fullName = next.fullName
  if (next.sex !== current.sex) patch.sex = next.sex
  if (!sameValue(next.birthDate, current.birthDate))
    patch.birthDate = next.birthDate
  if (!sameValue(next.phoneE164, current.phoneE164))
    patch.phoneE164 = next.phoneE164
  if (!sameValue(next.nationalId, current.nationalId))
    patch.nationalId = next.nationalId
  if (!sameValue(next.address, current.address)) patch.address = next.address
  if (!sameValue(next.bloodGroup, current.bloodGroup))
    patch.bloodGroup = next.bloodGroup
  if (!sameValue(next.emergencyContact, current.emergencyContact))
    patch.emergencyContact = next.emergencyContact
  return patch
}

// Pure: validates against the shared create schema, then builds either the
// full create payload or the changed-keys patch and the duplicate query.
export function buildPatientInput(
  values: PatientFormValues,
  current: Patient | null,
): BuildOutcome {
  const emergencyBlank =
    values.emergencyName.trim() === "" && values.emergencyPhone.trim() === ""
  const parsed = patientCreateSchema.safeParse({
    fullName: values.fullName,
    sex: values.sex,
    birthDate: blankToNull(values.birthDate),
    phoneE164: normalizeMobile(values.phone),
    nationalId: blankToNull(toAsciiDigits(values.nationalId)),
    address: blankToNull(values.address),
    bloodGroup: blankToNull(values.bloodGroup),
    emergencyContact: emergencyBlank
      ? null
      : {
          name: values.emergencyName,
          phoneE164: normalizeMobile(values.emergencyPhone) ?? "",
        },
  })
  if (!parsed.success) {
    const invalid = new Set<PatientField>()
    for (const issue of parsed.error.issues) {
      const field = SCHEMA_FIELD[String(issue.path[0])]
      if (field !== undefined) invalid.add(field)
    }
    return { kind: "invalid", invalid: [...invalid] }
  }

  const next = parsed.data
  if (current === null) {
    const request: PatientDuplicatesRequest = {
      fullName: next.fullName,
      birthDate: next.birthDate,
      phoneE164: next.phoneE164,
      nationalId: next.nationalId,
    }
    return {
      kind: "ok",
      save: { mode: "create", input: next },
      request,
      signature: JSON.stringify([next, request]),
    }
  }

  const patch = changedPatch(next, current)
  if (Object.keys(patch).length === 0) return { kind: "unchanged" }
  const request: PatientDuplicatesRequest = {
    fullName: next.fullName,
    birthDate: next.birthDate,
    phoneE164: next.phoneE164,
    nationalId: next.nationalId,
    excludeId: current.id,
  }
  return {
    kind: "ok",
    save: { mode: "edit", input: patch },
    request,
    signature: JSON.stringify([patch, request]),
  }
}

// Duplicate check first unless the staff member already confirmed this exact
// payload. A failed check never reaches save.
export async function submitPatientForm(
  values: PatientFormValues,
  current: Patient | null,
  deps: PatientSubmitDeps,
): Promise<PatientSubmitOutcome> {
  const built = buildPatientInput(values, current)
  if (built.kind === "invalid") {
    return { status: "invalid", invalid: built.invalid }
  }
  if (built.kind === "unchanged") {
    return { status: "unchanged" }
  }

  if (deps.confirmed !== built.signature) {
    let duplicates: PatientDuplicates
    try {
      duplicates = await deps.findDuplicates(built.request)
    } catch (error: unknown) {
      if (error instanceof ApiError) {
        return { status: "failed", messageKey: error.messageKey }
      }
      throw error
    }
    if (duplicates.data.length > 0) {
      return {
        status: "duplicates",
        signature: built.signature,
        matches: duplicates.data,
      }
    }
  }

  try {
    await deps.save(built.save)
    return { status: "saved" }
  } catch (error: unknown) {
    if (error instanceof ApiError) {
      return { status: "failed", messageKey: error.messageKey }
    }
    throw error
  }
}

export function patientToFormValues(
  patient: Patient | null,
): PatientFormValues {
  if (patient === null) {
    return {
      fullName: "",
      sex: "",
      birthDate: "",
      phone: "",
      nationalId: "",
      address: "",
      bloodGroup: "",
      emergencyName: "",
      emergencyPhone: "",
    }
  }
  return {
    fullName: patient.fullName,
    sex: patient.sex,
    birthDate: patient.birthDate ?? "",
    phone: patient.phoneE164 ?? "",
    nationalId: patient.nationalId ?? "",
    address: patient.address ?? "",
    bloodGroup: patient.bloodGroup ?? "",
    emergencyName: patient.emergencyContact?.name ?? "",
    emergencyPhone: patient.emergencyContact?.phoneE164 ?? "",
  }
}

export type PatientFormProps = {
  readonly locale: Locale
  readonly clinicId: string
  readonly current: Patient | null
  readonly pending: boolean
  readonly onSave: (save: PatientSave) => Promise<unknown>
  readonly onCancel: () => void
}

type PendingDuplicates = {
  readonly signature: string
  readonly matches: PatientDuplicates["data"]
}

type TrackingKey = {
  readonly id: string | null
  readonly updatedAt: string | null
}

function trackingKey(current: Patient | null): TrackingKey {
  return current === null
    ? { id: null, updatedAt: null }
    : { id: current.id, updatedAt: current.updatedAt }
}

// Save and duplicate-check failures stay visible with a retry action.
export function FailureNotice({
  locale,
  messageKey,
  onRetry,
}: {
  readonly locale: Locale
  readonly messageKey: TranslationKey
  readonly onRetry: () => void
}) {
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center justify-between gap-2 text-sm text-red-700"
    >
      <p>{translate(locale, messageKey)}</p>
      <Button variant="secondary" onClick={onRetry}>
        {patientT(locale, "retry")}
      </Button>
    </div>
  )
}

export function PatientForm({
  locale,
  clinicId,
  current,
  pending,
  onSave,
  onCancel,
}: PatientFormProps) {
  const [tracked, setTracked] = useState(() => trackingKey(current))
  const [values, setValues] = useState(() => patientToFormValues(current))
  const [invalid, setInvalid] = useState<readonly PatientField[]>([])
  const [failure, setFailure] = useState<TranslationKey | null>(null)
  const [duplicates, setDuplicates] = useState<PendingDuplicates | null>(null)

  // Values reset only when the server record changes, after a successful save.
  const key = trackingKey(current)
  if (key.id !== tracked.id || key.updatedAt !== tracked.updatedAt) {
    setTracked(key)
    setValues(patientToFormValues(current))
    setInvalid([])
    setFailure(null)
    setDuplicates(null)
  }

  const t = (name: PatientKey) => patientT(locale, name)
  const base = (name: TranslationKey) => translate(locale, name)
  const errorText = base("errors.validation")
  const fieldError = (field: PatientField): string | undefined =>
    invalid.includes(field) ? errorText : undefined

  function update(field: keyof PatientFormValues, value: string) {
    setValues((previous) => ({ ...previous, [field]: value }))
    setDuplicates(null)
  }

  async function run(confirmed: string | null) {
    if (pending) return
    setFailure(null)
    const outcome = await submitPatientForm(values, current, {
      confirmed,
      findDuplicates: (request) => findPatientDuplicates(clinicId, request),
      save: onSave,
    })
    if (outcome.status === "invalid") {
      setInvalid(outcome.invalid)
      setDuplicates(null)
    } else if (outcome.status === "unchanged") {
      onCancel()
    } else if (outcome.status === "duplicates") {
      setDuplicates({ signature: outcome.signature, matches: outcome.matches })
    } else if (outcome.status === "failed") {
      setFailure(outcome.messageKey)
    } else {
      setInvalid([])
      setDuplicates(null)
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    // Matches are shown first; saving then needs the explicit continue button.
    if (duplicates !== null) return
    void run(null)
  }

  return (
    <form
      noValidate
      onSubmit={handleSubmit}
      lang={locale}
      dir={direction(locale)}
      className="space-y-4 text-start"
    >
      <fieldset disabled={pending} className="m-0 space-y-4 border-0 p-0">
        <Input
          name="fullName"
          label={t("fullName")}
          value={values.fullName}
          required
          onChange={(event) => update("fullName", event.target.value)}
          error={fieldError("fullName")}
        />
        <Select
          name="sex"
          label={t("sex")}
          chooseLabel={base("ui.choose")}
          options={SEX_OPTIONS.map((option) => ({
            value: option.value,
            label: t(option.key),
          }))}
          value={values.sex}
          onChange={(event) => update("sex", event.target.value)}
          error={fieldError("sex")}
        />
        <Input
          name="birthDate"
          type="date"
          dir="ltr"
          label={t("birthDate")}
          value={values.birthDate}
          onChange={(event) => update("birthDate", event.target.value)}
          error={fieldError("birthDate")}
        />
        <Input
          name="phoneE164"
          type="tel"
          inputMode="tel"
          dir="ltr"
          label={t("phoneE164")}
          value={values.phone}
          onChange={(event) => update("phone", event.target.value)}
          error={fieldError("phone")}
        />
        <Input
          name="nationalId"
          inputMode="numeric"
          dir="ltr"
          label={t("nationalId")}
          value={values.nationalId}
          onChange={(event) => update("nationalId", event.target.value)}
          error={fieldError("nationalId")}
        />
        <Input
          name="address"
          label={t("address")}
          value={values.address}
          onChange={(event) => update("address", event.target.value)}
          error={fieldError("address")}
        />
        <Select
          name="bloodGroup"
          dir="ltr"
          label={t("bloodGroup")}
          chooseLabel={base("ui.choose")}
          options={BLOOD_GROUPS.map((group) => ({
            value: group,
            label: group,
          }))}
          value={values.bloodGroup}
          onChange={(event) => update("bloodGroup", event.target.value)}
          error={fieldError("bloodGroup")}
        />
        <fieldset className="m-0 space-y-4 border-0 p-0">
          <legend className="text-start text-sm font-medium text-slate-900">
            {t("emergencyContact")}
          </legend>
          <Input
            name="emergencyName"
            label={t("emergencyName")}
            value={values.emergencyName}
            onChange={(event) => update("emergencyName", event.target.value)}
            error={fieldError("emergency")}
          />
          <Input
            name="emergencyPhone"
            type="tel"
            inputMode="tel"
            dir="ltr"
            label={t("phoneE164")}
            value={values.emergencyPhone}
            onChange={(event) => update("emergencyPhone", event.target.value)}
          />
        </fieldset>

        {duplicates === null ? null : (
          <section className="space-y-2 rounded-md border border-amber-300 bg-amber-50 p-3">
            <h2 className="text-sm font-medium text-slate-900">
              {t("duplicates")}
            </h2>
            <ul className="list-disc ps-5 text-sm text-slate-900">
              {duplicates.matches.map((match) => (
                <li key={match.id}>{match.fullName}</li>
              ))}
            </ul>
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setDuplicates(null)}>
                {base("services.edit")}
              </Button>
              <Button onClick={() => void run(duplicates.signature)}>
                {t("continue")}
              </Button>
            </div>
          </section>
        )}

        {failure === null ? null : (
          <FailureNotice
            locale={locale}
            messageKey={failure}
            onRetry={() => void run(null)}
          />
        )}
        {duplicates === null ? (
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={onCancel}>
              {base("services.cancel")}
            </Button>
            <Button type="submit">{base("services.save")}</Button>
          </div>
        ) : null}
      </fieldset>
    </form>
  )
}
