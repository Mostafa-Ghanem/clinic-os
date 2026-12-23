import { sql } from "drizzle-orm"
import {
  check,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core"
import { clinics } from "./locations.ts"

export const callbackEvents = pgTable(
  "callback_events",
  {
    id: uuid("id").primaryKey(),
    clinicId: uuid("clinic_id")
      .notNull()
      .references(() => clinics.id),
    provider: text("provider").notNull(),
    eventId: text("event_id").notNull(),
    occurredAt: timestamp("occurred_at", {
      withTimezone: true,
      mode: "string",
    }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    unique("callback_events_clinic_id_provider_event_id_key").on(
      t.clinicId,
      t.provider,
      t.eventId,
    ),
    check(
      "callback_events_provider_ck",
      sql`${t.provider} ~ '^[a-z][a-z0-9_]{1,31}$'`,
    ),
    check(
      "callback_events_event_id_ck",
      sql`char_length(${t.eventId}) BETWEEN 1 AND 200`,
    ),
  ],
)
