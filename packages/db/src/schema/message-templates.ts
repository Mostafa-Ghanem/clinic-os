import { sql } from "drizzle-orm"
import {
  check,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core"
import { clinics } from "./locations.ts"

export const messageTemplates = pgTable(
  "message_templates",
  {
    id: uuid("id").primaryKey(),
    clinicId: uuid("clinic_id")
      .notNull()
      .references(() => clinics.id),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" })
      .notNull()
      .defaultNow(),
    deletedAt: timestamp("deleted_at", { withTimezone: true, mode: "string" }),
    kind: text("kind")
      .$type<
        "booking_confirmation" | "reminder_24h" | "reminder_2h" | "follow_up"
      >()
      .notNull(),
    locale: text("locale").$type<"ar" | "en">().notNull(),
    body: text("body").notNull(),
    variables: text("variables").array().notNull().default(sql`'{}'::text[]`),
    providerTemplateName: text("provider_template_name"),
  },
  (t) => [
    unique("message_templates_clinic_id_id_key").on(t.clinicId, t.id),
    uniqueIndex("message_templates_active_uq")
      .on(t.clinicId, t.kind, t.locale)
      .where(sql`${t.deletedAt} IS NULL`),
    check(
      "message_templates_kind_ck",
      sql`${t.kind} IN ('booking_confirmation','reminder_24h','reminder_2h','follow_up')`,
    ),
    check("message_templates_locale_ck", sql`${t.locale} IN ('ar','en')`),
    check("message_templates_body_ck", sql`char_length(btrim(${t.body})) > 0`),
    check(
      "message_templates_variables_ck",
      sql`array_position(${t.variables},NULL) IS NULL`,
    ),
  ],
)
