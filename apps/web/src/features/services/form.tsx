import type { Locale, TranslationKey } from "@clinic-os/i18n"
import { direction, translate } from "@clinic-os/i18n"
import {
  type Service,
  type ServiceKind,
  serviceCreateSchema,
  servicePatchSchema,
} from "@clinic-os/shared/services"
import { Button, Input, Select } from "@clinic-os/ui/controls"
import type { FormEvent } from "react"
import { useState } from "react"
import {
  ApiError,
  formatEgp,
  parseEgp,
  toAsciiDigits,
} from "../../lib/client.ts"
import type { ServiceCreateInput } from "./api.ts"

export type ServiceFormMode = "create" | "edit"
export type ServiceFormField =
  "nameAr" | "nameEn" | "kind" | "durationMin" | "price"

export type ServiceFormValues = {
  nameAr: string
  nameEn: string
  kind: string
  durationMin: string
  price: string
  onlineVisible: boolean
}

// The caller narrows on mode: create calls createService, edit calls
// updateService with the patch, which never carries providerIds.
export type ServiceFormSave =
  | { readonly mode: "create"; readonly input: ServiceCreateInput }
  | { readonly mode: "edit"; readonly input: ServicePatchInput }

type ServicePatchInput = {
  readonly nameAr: string
  readonly nameEn: string | null
  readonly kind: ServiceKind
  readonly durationMin: number
  readonly pricePiastres: number
  readonly onlineVisible: boolean
}

export type ServiceFormBuild =
  | { readonly ok: true; readonly save: ServiceFormSave }
  | { readonly ok: false; readonly invalid: readonly ServiceFormField[] }

export type ServiceFormOutcome =
  | {
      readonly status: "invalid"
      readonly invalid: readonly ServiceFormField[]
    }
  | { readonly status: "saved" }
  | { readonly status: "failed"; readonly messageKey: TranslationKey }

export type ServiceFormProps = {
  locale: Locale
  current: Service | null
  pending: boolean
  onSave: (save: ServiceFormSave) => Promise<unknown>
  onCancel: () => void
}

const KIND_OPTIONS: ReadonlyArray<{
  readonly value: ServiceKind
  readonly key: TranslationKey
}> = [
  { value: "consultation", key: "services.consultation" },
  { value: "follow_up", key: "services.follow_up" },
  { value: "procedure", key: "services.procedure" },
]

const FIELD_BY_SCHEMA_PATH: Readonly<Record<string, ServiceFormField>> = {
  nameAr: "nameAr",
  nameEn: "nameEn",
  kind: "kind",
  durationMin: "durationMin",
  pricePiastres: "price",
}

const DURATION_DIGITS = /^[0-9]+$/
const NO_PIASTRES = -1

// Converts integer piastres to the exact editable EGP text, e.g. 125050 -> "1250.50".
export function piastresToEgpInput(piastres: number): string {
  const whole = Math.floor(piastres / 100)
  const fraction = String(piastres % 100).padStart(2, "0")
  return `${whole}.${fraction}`
}

export function serviceToFormValues(
  service: Service | null,
): ServiceFormValues {
  if (service === null) {
    return {
      nameAr: "",
      nameEn: "",
      kind: "",
      durationMin: "",
      price: "",
      onlineVisible: false,
    }
  }
  return {
    nameAr: service.nameAr,
    nameEn: service.nameEn ?? "",
    kind: service.kind,
    durationMin: String(service.durationMin),
    price: piastresToEgpInput(service.pricePiastres),
    onlineVisible: service.onlineVisible,
  }
}

// Pure validation: the price is read with parseEgp (null is a field error),
// then the shared schema decides the rest. Nothing is sent from here.
export function buildServiceFormInput(
  values: ServiceFormValues,
  mode: ServiceFormMode,
): ServiceFormBuild {
  const invalid = new Set<ServiceFormField>()
  const piastres = parseEgp(values.price)
  if (piastres === null) {
    invalid.add("price")
  }

  const durationText = toAsciiDigits(values.durationMin.trim())
  const durationMin = DURATION_DIGITS.test(durationText)
    ? Number(durationText)
    : Number.NaN
  const nameEn = values.nameEn.trim()
  const candidate = {
    nameAr: values.nameAr.trim(),
    nameEn: nameEn === "" ? null : nameEn,
    kind: values.kind,
    durationMin,
    pricePiastres: piastres ?? NO_PIASTRES,
    onlineVisible: values.onlineVisible,
  }

  const markIssues = (
    issues: readonly { readonly path: readonly PropertyKey[] }[],
  ): void => {
    for (const issue of issues) {
      const field = FIELD_BY_SCHEMA_PATH[String(issue.path[0])]
      if (field !== undefined) {
        invalid.add(field)
      }
    }
  }

  if (mode === "create") {
    const parsed = serviceCreateSchema.safeParse(candidate)
    if (!parsed.success) {
      markIssues(parsed.error.issues)
    }
    if (invalid.size > 0 || !parsed.success) {
      return { ok: false, invalid: [...invalid] }
    }
    return {
      ok: true,
      save: {
        mode: "create",
        input: {
          nameAr: parsed.data.nameAr,
          nameEn: parsed.data.nameEn,
          kind: parsed.data.kind,
          durationMin: parsed.data.durationMin,
          pricePiastres: parsed.data.pricePiastres,
          onlineVisible: parsed.data.onlineVisible,
        },
      },
    }
  }

  const parsed = servicePatchSchema.safeParse(candidate)
  if (!parsed.success) {
    markIssues(parsed.error.issues)
  }
  if (invalid.size > 0 || !parsed.success) {
    return { ok: false, invalid: [...invalid] }
  }
  return {
    ok: true,
    save: {
      mode: "edit",
      input: {
        nameAr: candidate.nameAr,
        nameEn: candidate.nameEn,
        kind: parsed.data.kind ?? "consultation",
        durationMin: parsed.data.durationMin ?? durationMin,
        pricePiastres: parsed.data.pricePiastres ?? NO_PIASTRES,
        onlineVisible: parsed.data.onlineVisible ?? false,
      },
    },
  }
}

// Runs validation and, only when it passes, one save call. A rejected save
// is reported as a message key so the caller keeps every field value.
export async function submitServiceForm(
  values: ServiceFormValues,
  mode: ServiceFormMode,
  save: (request: ServiceFormSave) => Promise<unknown>,
): Promise<ServiceFormOutcome> {
  const built = buildServiceFormInput(values, mode)
  if (!built.ok) {
    return { status: "invalid", invalid: built.invalid }
  }
  try {
    await save(built.save)
    return { status: "saved" }
  } catch (error: unknown) {
    if (error instanceof ApiError) {
      return { status: "failed", messageKey: error.messageKey }
    }
    throw error
  }
}

type TrackingKey = {
  readonly id: string | null
  readonly updatedAt: string | null
}

function trackingKey(current: Service | null): TrackingKey {
  return current === null
    ? { id: null, updatedAt: null }
    : { id: current.id, updatedAt: current.updatedAt }
}

export function ServiceForm({
  locale,
  current,
  pending,
  onSave,
  onCancel,
}: ServiceFormProps) {
  const [tracked, setTracked] = useState(() => trackingKey(current))
  const [values, setValues] = useState(() => serviceToFormValues(current))
  const [invalid, setInvalid] = useState<readonly ServiceFormField[]>([])
  const [failure, setFailure] = useState<TranslationKey | null>(null)

  // Field edits survive a failed save. Values are replaced only when the
  // server DTO changes, which happens after a successful save.
  const key = trackingKey(current)
  if (key.id !== tracked.id || key.updatedAt !== tracked.updatedAt) {
    setTracked(key)
    setValues(serviceToFormValues(current))
    setInvalid([])
    setFailure(null)
  }

  const mode: ServiceFormMode = current === null ? "create" : "edit"
  const errorText = translate(locale, "errors.validation")
  const fieldError = (field: ServiceFormField): string | undefined =>
    invalid.includes(field) ? errorText : undefined
  const priceValue = parseEgp(values.price)

  function update<K extends keyof ServiceFormValues>(
    field: K,
    value: ServiceFormValues[K],
  ) {
    setValues((previous) => ({ ...previous, [field]: value }))
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending) {
      return
    }
    setFailure(null)
    const outcome = await submitServiceForm(values, mode, onSave)
    if (outcome.status === "invalid") {
      setInvalid(outcome.invalid)
    } else if (outcome.status === "failed") {
      setInvalid([])
      setFailure(outcome.messageKey)
    } else {
      setInvalid([])
    }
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
          name="nameAr"
          label={translate(locale, "services.nameAr")}
          value={values.nameAr}
          required
          onChange={(event) => update("nameAr", event.target.value)}
          error={fieldError("nameAr")}
        />
        <Input
          name="nameEn"
          label={translate(locale, "services.nameEn")}
          value={values.nameEn}
          onChange={(event) => update("nameEn", event.target.value)}
          error={fieldError("nameEn")}
        />
        <Select
          name="kind"
          label={translate(locale, "services.kind")}
          chooseLabel={translate(locale, "services.pickType")}
          options={KIND_OPTIONS.map((option) => ({
            value: option.value,
            label: translate(locale, option.key),
          }))}
          value={values.kind}
          onChange={(event) => update("kind", event.target.value)}
          error={fieldError("kind")}
        />
        <Input
          name="durationMin"
          type="number"
          inputMode="numeric"
          dir="ltr"
          min={5}
          max={240}
          step={5}
          label={translate(locale, "services.duration")}
          value={values.durationMin}
          onChange={(event) => update("durationMin", event.target.value)}
          error={fieldError("durationMin")}
        />
        <div className="space-y-1">
          <Input
            name="price"
            inputMode="decimal"
            dir="ltr"
            label={translate(locale, "services.price")}
            value={values.price}
            onChange={(event) => update("price", event.target.value)}
            error={fieldError("price")}
          />
          {priceValue === null ? null : (
            <p dir="ltr" className="text-sm text-slate-600">
              {formatEgp(priceValue, locale)}
            </p>
          )}
        </div>
        <label className="flex items-center gap-2 text-sm text-slate-900">
          <input
            type="checkbox"
            name="onlineVisible"
            checked={values.onlineVisible}
            onChange={(event) => update("onlineVisible", event.target.checked)}
            className="size-4"
          />
          {translate(locale, "services.visible")}
        </label>
        {failure === null ? null : (
          <p role="alert" className="text-sm text-red-700">
            {translate(locale, failure)}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onCancel}>
            {translate(locale, "services.cancel")}
          </Button>
          <Button type="submit">{translate(locale, "services.save")}</Button>
        </div>
      </fieldset>
    </form>
  )
}
