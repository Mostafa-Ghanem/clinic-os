import type { Locale } from "@clinic-os/i18n"
import { direction, featureTranslator, translate } from "@clinic-os/i18n"
import {
  type BookingSettings,
  type BookingSettingsUpdate,
  bookingSettingsSchema,
  bookingSettingsUpdateSchema,
  type MessageTemplate,
} from "@clinic-os/shared/booking-settings"
import { Button, cx, FIELD_CLASS, Input } from "@clinic-os/ui/controls"
import {
  type QueryClient,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query"
import type { FormEvent, ReactNode } from "react"
import { useState } from "react"
import {
  ApiError,
  apiRequest,
  parseEgp,
  type ResponseSchema,
} from "../../lib/client.ts"
import ar from "./ar.json" with { type: "json" }
import en from "./en.json" with { type: "json" }

const t = featureTranslator(ar, en)
const path = (id: string) =>
  `/v1/clinics/${encodeURIComponent(id)}/booking-settings`
export const bookingSettingsQueryKey = (id: string) =>
  ["booking-settings", id] as const
const response: ResponseSchema<BookingSettings> = {
  parse(input) {
    if (typeof input !== "object" || input === null || !("data" in input))
      throw new TypeError("Invalid booking settings response")
    return bookingSettingsSchema.parse(input.data)
  },
}

export function createBookingSettingsDraft({
  slug,
  depositCapability,
  ...draft
}: BookingSettings): BookingSettingsUpdate {
  void slug
  void depositCapability
  return draft
}

export function buildBookingSettingsPayload(
  settings: BookingSettings,
  form: FormData,
  templates: readonly MessageTemplate[],
): BookingSettingsUpdate | null {
  const text = (name: string) => form.get(name)?.toString() ?? ""
  const depositPiastres = settings.depositCapability
    ? parseEgp(text("depositPiastres"))
    : 0
  const parsed = bookingSettingsUpdateSchema.safeParse({
    published: form.has("published"),
    publicBio: text("publicBio") || null,
    bookingMode: text("bookingMode"),
    depositPiastres,
    remindersEnabled: form.has("remindersEnabled"),
    reminderChannel: text("reminderChannel"),
    smsFallback: form.has("smsFallback"),
    templates,
  })
  return depositPiastres !== null && parsed.success ? parsed.data : null
}

export async function saveBookingSettings(
  client: QueryClient,
  clinicId: string,
  input: BookingSettingsUpdate,
): Promise<BookingSettings> {
  const saved = await apiRequest(path(clinicId), response, {
    method: "PUT",
    body: input,
  })
  client.setQueryData(bookingSettingsQueryKey(clinicId), saved)
  await client.invalidateQueries({
    queryKey: bookingSettingsQueryKey(clinicId),
  })
  return saved
}

export type BookingTemplateEditorProps = {
  readonly locale: Locale
  readonly templates: readonly MessageTemplate[]
  readonly disabled: boolean
  readonly onChange: (templates: readonly MessageTemplate[]) => void
}

type ToggleProps = {
  readonly name: string
  readonly label: string
  readonly checked: boolean
  readonly disabled: boolean
}
function Toggle({ name, label, checked, disabled }: ToggleProps) {
  return (
    <label className="flex min-h-11 items-center gap-3">
      <input
        type="checkbox"
        className="size-5 flex-none"
        name={name}
        defaultChecked={checked}
        disabled={disabled}
      />
      <span>{label}</span>
    </label>
  )
}

type ChoiceProps = {
  readonly name: string
  readonly label: string
  readonly value: string
  readonly disabled: boolean
  readonly options: readonly {
    readonly value: string
    readonly label: string
  }[]
}
function Choice({ name, label, value, disabled, options }: ChoiceProps) {
  return (
    <label className="block space-y-1 text-start">
      <span>{label}</span>
      <select
        name={name}
        defaultValue={value}
        disabled={disabled}
        className={cx(FIELD_CLASS, "border-field")}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  )
}

export function BookingSettingsPage({
  locale,
  clinicId,
  templateEditor: TemplateEditor,
}: {
  readonly locale: Locale
  readonly clinicId: string
  readonly templateEditor?:
    | ((props: BookingTemplateEditorProps) => ReactNode)
    | undefined
}) {
  const client = useQueryClient()
  const query = useQuery({
    queryKey: bookingSettingsQueryKey(clinicId),
    queryFn: () => apiRequest(path(clinicId), response),
    retry: false,
  })
  const [templates, setTemplates] = useState<readonly MessageTemplate[] | null>(
    null,
  )
  const [invalid, setInvalid] = useState(false)
  const settings = query.data
  const save = useMutation({
    mutationFn: (input: BookingSettingsUpdate) =>
      saveBookingSettings(client, clinicId, input),
    onSuccess: () => setTemplates(null),
  })
  if (settings === undefined)
    return (
      <p dir={direction(locale)} role={query.isError ? "alert" : "status"}>
        {query.isError
          ? translate(locale, "errors.internal")
          : t(locale, "loading")}
      </p>
    )
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const input = buildBookingSettingsPayload(
      settings,
      new FormData(event.currentTarget),
      templates ?? settings.templates,
    )
    setInvalid(input === null)
    if (input !== null) save.mutate(input)
  }
  const saveError = save.isError
    ? translate(
        locale,
        save.error instanceof ApiError
          ? save.error.messageKey
          : "errors.internal",
      )
    : null

  return (
    <div
      dir={direction(locale)}
      className="mx-auto max-w-3xl space-y-5 text-start"
    >
      <header>
        <h1 className="text-2xl">{t(locale, "title")}</h1>
        <p>{t(locale, "publicUrl")}</p>
        <a
          href={`/book/${encodeURIComponent(settings.slug)}`}
          className="inline-flex min-h-11 items-center font-semibold underline"
        >
          <bdi dir="ltr">/book/{settings.slug}</bdi>
        </a>
      </header>
      <form
        key={JSON.stringify(settings)}
        noValidate
        className="space-y-4"
        onSubmit={submit}
      >
        <fieldset
          disabled={save.isPending}
          className="m-0 space-y-4 rounded-xl border border-line bg-surface p-4"
        >
          <Toggle
            name="published"
            label={t(locale, "published")}
            checked={settings.published}
            disabled={save.isPending}
          />
          <label className="block space-y-1 text-start">
            <span>{t(locale, "publicBio")}</span>
            <textarea
              name="publicBio"
              maxLength={500}
              defaultValue={settings.publicBio ?? ""}
              className={cx(FIELD_CLASS, "min-h-24 border-field")}
            />
          </label>
          <Choice
            name="bookingMode"
            label={t(locale, "bookingMode")}
            value={settings.bookingMode}
            disabled={save.isPending}
            options={[
              { value: "instant", label: t(locale, "instant") },
              { value: "approval", label: t(locale, "approval") },
            ]}
          />
          <Toggle
            name="remindersEnabled"
            label={t(locale, "remindersEnabled")}
            checked={settings.remindersEnabled}
            disabled={save.isPending}
          />
          <p className="text-sm">{t(locale, "reminderPolicy")}</p>
          <Choice
            name="reminderChannel"
            label={t(locale, "reminderChannel")}
            value={settings.reminderChannel}
            disabled={save.isPending}
            options={[
              { value: "chat", label: t(locale, "chat") },
              { value: "sms", label: t(locale, "sms") },
            ]}
          />
          <Toggle
            name="smsFallback"
            label={t(locale, "smsFallback")}
            checked={settings.smsFallback}
            disabled={save.isPending}
          />
          {settings.depositCapability ? (
            <Input
              name="depositPiastres"
              label={t(locale, "deposit")}
              type="text"
              inputMode="decimal"
              dir="ltr"
              defaultValue={(settings.depositPiastres / 100).toFixed(2)}
            />
          ) : null}
          {/* An element, not a call: the editor has its own hooks, which a
              call would add to this component once the settings arrive. */}
          {TemplateEditor === undefined ? null : (
            <TemplateEditor
              locale={locale}
              templates={templates ?? settings.templates}
              disabled={save.isPending}
              onChange={setTemplates}
            />
          )}
        </fieldset>
        {invalid ? (
          <p role="alert" className="text-danger">
            {translate(locale, "errors.validation")}
          </p>
        ) : null}
        {saveError !== null ? (
          <p role="alert" className="text-danger">
            {saveError}
          </p>
        ) : null}
        <Button type="submit" size="big" disabled={save.isPending}>
          {save.isPending ? t(locale, "saving") : t(locale, "save")}
        </Button>
      </form>
    </div>
  )
}
