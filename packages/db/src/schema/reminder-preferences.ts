import { sql } from "drizzle-orm"
import {
  boolean,
  check,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core"
import { clinics } from "./locations.ts"

export const reminderPreferences = pgTable(
  "reminder_preferences",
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
    phoneE164: text("phone_e164").notNull(),
    optedIn: boolean("opted_in").notNull().default(false),
    stoppedAt: timestamp("stopped_at", { withTimezone: true, mode: "string" }),
  },
  (t) => [
    unique("reminder_preferences_clinic_id_id_key").on(t.clinicId, t.id),
    unique("reminder_preferences_clinic_id_phone_e164_key").on(
      t.clinicId,
      t.phoneE164,
    ),
    check(
      "reminder_preferences_phone_ck",
      sql`${t.phoneE164} ~ '^[+]20(10|11|12|15)[0-9]{8}$'`,
    ),
    check(
      "reminder_preferences_stopped_ck",
      sql`NOT ${t.optedIn} OR ${t.stoppedAt} IS NULL`,
    ),
  ],
)
