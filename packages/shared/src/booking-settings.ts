import { z } from "zod"
import { moneySchema } from "./base.ts"
import { publicClinicSlugSchema } from "./booking.ts"

export const scheduledTemplateKindSchema = z.enum([
  "booking_confirmation",
  "reminder_24h",
  "reminder_2h",
])
export const templateLocaleSchema = z.enum(["ar", "en"])
export const templateVariableSchema = z.enum([
  "clinicName",
  "cairoDate",
  "cairoTime",
  "bookingCode",
])

const PLACEHOLDER = /\{\{([A-Za-z][A-Za-z0-9]*)\}\}/g

function placeholders(body: string): string[] | null {
  const names = Array.from(
    body.matchAll(PLACEHOLDER),
    (match) => match[1] ?? "",
  )
  const remainder = body.replace(PLACEHOLDER, "")
  if (remainder.includes("{") || remainder.includes("}")) {
    return null
  }
  return names
}

export const messageTemplateSchema = z
  .strictObject({
    kind: scheduledTemplateKindSchema,
    locale: templateLocaleSchema,
    body: z.string().trim().min(1).max(500),
    variables: z.array(templateVariableSchema),
  })
  .superRefine(({ body, variables }, context) => {
    const names = placeholders(body)
    if (
      names === null ||
      names.some((name) => !templateVariableSchema.safeParse(name).success) ||
      new Set(variables).size !== variables.length ||
      new Set(names).size !== names.length ||
      names.length !== variables.length ||
      names.slice().sort().join("|") !== variables.slice().sort().join("|")
    ) {
      context.addIssue({
        code: "custom",
        message: "Invalid template variables",
        path: ["variables"],
      })
    }
  })

const settingsFields = {
  published: z.boolean(),
  publicBio: z.string().max(500).nullable(),
  bookingMode: z.enum(["instant", "approval"]),
  depositPiastres: moneySchema,
  remindersEnabled: z.boolean(),
  reminderChannel: z.enum(["chat", "sms"]),
  smsFallback: z.boolean(),
  templates: z.array(messageTemplateSchema),
}

export const bookingSettingsUpdateSchema = z
  .strictObject(settingsFields)
  .superRefine((settings, context) => {
    const seen = new Set<string>()
    for (const template of settings.templates) {
      const key = `${template.kind}:${template.locale}`
      if (seen.has(key)) {
        context.addIssue({
          code: "custom",
          message: "Duplicate template",
          path: ["templates"],
        })
      }
      seen.add(key)
    }
    const required = settings.remindersEnabled
      ? scheduledTemplateKindSchema.options
      : settings.published
        ? ["booking_confirmation"]
        : []
    for (const kind of required) {
      if (!seen.has(`${kind}:ar`)) {
        context.addIssue({
          code: "custom",
          message: "Arabic template required",
          path: ["templates"],
        })
      }
    }
  })

export const bookingSettingsSchema = bookingSettingsUpdateSchema.safeExtend({
  slug: publicClinicSlugSchema,
  depositCapability: z.boolean(),
})

export type MessageTemplate = z.infer<typeof messageTemplateSchema>
export type BookingSettingsUpdate = z.infer<typeof bookingSettingsUpdateSchema>
export type BookingSettings = z.infer<typeof bookingSettingsSchema>
export type TemplateVariables = Readonly<
  Record<z.infer<typeof templateVariableSchema>, string>
>

export function selectMessageTemplate(
  templates: readonly MessageTemplate[],
  kind: MessageTemplate["kind"],
  locale: MessageTemplate["locale"],
): MessageTemplate | undefined {
  return (
    templates.find(
      (template) => template.kind === kind && template.locale === locale,
    ) ??
    templates.find(
      (template) => template.kind === kind && template.locale === "ar",
    )
  )
}

export function renderMessageTemplate(
  template: MessageTemplate,
  values: TemplateVariables,
): string {
  const parsed = messageTemplateSchema.parse(template)
  return parsed.body.replace(
    PLACEHOLDER,
    (_, name: string) => values[templateVariableSchema.parse(name)],
  )
}
