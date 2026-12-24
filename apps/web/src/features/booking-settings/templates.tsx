import type { Locale } from "@clinic-os/i18n"
import { direction, featureTranslator } from "@clinic-os/i18n"
import {
  type MessageTemplate,
  messageTemplateSchema,
  renderMessageTemplate,
  templateVariableSchema,
} from "@clinic-os/shared/booking-settings"
import type { Role } from "@clinic-os/shared/permissions"
import { cx, FIELD_CLASS } from "@clinic-os/ui/controls"
import { useState } from "react"
import ar from "./templates/ar.json" with { type: "json" }
import en from "./templates/en.json" with { type: "json" }

const t = featureTranslator(ar, en)
const KINDS = ["booking_confirmation", "reminder_24h", "reminder_2h"] as const
const LOCALES = ["ar", "en"] as const
const SAMPLE = {
  clinicName: "عيادة تجريبية",
  cairoDate: "2026-12-23",
  cairoTime: "10:30",
  bookingCode: "AB12CD34EF56",
}

export const canEditBookingSettings = (role: Role): boolean => role === "owner"

export function updateTemplate(
  templates: readonly MessageTemplate[],
  kind: MessageTemplate["kind"],
  locale: MessageTemplate["locale"],
  body: string,
): MessageTemplate[] {
  const variables = Array.from(
    body.matchAll(/\{\{([A-Za-z][A-Za-z0-9]*)\}\}/g),
    (match) => match[1] ?? "",
  )
    .map((name) => templateVariableSchema.safeParse(name))
    .filter((result) => result.success)
    .map((result) => result.data)
  const next: MessageTemplate = { kind, locale, body, variables }
  return [
    ...templates.filter((item) => item.kind !== kind || item.locale !== locale),
    next,
  ].sort((a, b) =>
    `${a.kind}:${a.locale}`.localeCompare(`${b.kind}:${b.locale}`),
  )
}

export function BookingTemplateEditor({
  locale,
  templates,
  disabled,
  onChange,
}: {
  readonly locale: Locale
  readonly templates: readonly MessageTemplate[]
  readonly disabled: boolean
  readonly onChange: (templates: readonly MessageTemplate[]) => void
}) {
  const [invalid, setInvalid] = useState(false)
  const hasInvalidTemplate =
    invalid ||
    templates.some(
      (template) => !messageTemplateSchema.safeParse(template).success,
    )
  return (
    <section aria-label={t(locale, "title")} className="space-y-4">
      <h2 className="text-xl font-semibold">{t(locale, "title")}</h2>
      <p>{t(locale, "help")}</p>
      {KINDS.map((kind) => (
        <fieldset
          key={kind}
          className="m-0 space-y-3 rounded-xl border border-line p-3"
          disabled={disabled}
        >
          <legend className="font-semibold">{t(locale, kind)}</legend>
          {LOCALES.map((templateLocale) => {
            const template = templates.find(
              (item) => item.kind === kind && item.locale === templateLocale,
            )
            const body = template?.body ?? ""
            const parsed =
              template === undefined ||
              messageTemplateSchema.safeParse(template).success
            let preview = ""
            if (template !== undefined && parsed)
              preview = renderMessageTemplate(template, SAMPLE)
            return (
              <label
                key={templateLocale}
                className="block space-y-1 text-start"
              >
                <span>{t(locale, templateLocale)}</span>
                <textarea
                  aria-label={`${t(locale, kind)} — ${t(locale, templateLocale)}`}
                  aria-invalid={!parsed || invalid}
                  value={body}
                  maxLength={500}
                  onChange={(event) => {
                    const next = updateTemplate(
                      templates,
                      kind,
                      templateLocale,
                      event.currentTarget.value,
                    )
                    const current = next.find(
                      (item) =>
                        item.kind === kind && item.locale === templateLocale,
                    )
                    const valid =
                      current !== undefined &&
                      messageTemplateSchema.safeParse(current).success
                    setInvalid(!valid)
                    onChange(next)
                  }}
                  className={cx(FIELD_CLASS, "min-h-20 border-field")}
                />
                {template !== undefined && parsed ? (
                  <p className="rounded-lg bg-sunken px-3 py-2 text-sm">
                    <span className="sr-only">{t(locale, "preview")}: </span>
                    {preview}
                  </p>
                ) : null}
              </label>
            )
          })}
        </fieldset>
      ))}
      {hasInvalidTemplate ? (
        <p role="alert" className="text-danger">
          {t(locale, "invalid")}
        </p>
      ) : null}
      <p dir={direction(locale)} className="text-sm">
        {t(locale, "variables")}
      </p>
    </section>
  )
}
