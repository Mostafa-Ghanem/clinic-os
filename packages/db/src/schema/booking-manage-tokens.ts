import { sql } from "drizzle-orm"
import {
  check,
  foreignKey,
  index,
  pgTable,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core"
import { digest } from "./booking-phone-challenges.ts"
import { clinics } from "./locations.ts"
import { appointments } from "./scheduling.ts"

export const bookingManageTokens = pgTable(
  "booking_manage_tokens",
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
    appointmentId: uuid("appointment_id").notNull(),
    tokenDigest: digest("token_digest").notNull(),
    expiresAt: timestamp("expires_at", {
      withTimezone: true,
      mode: "string",
    }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true, mode: "string" }),
  },
  (t) => [
    unique("booking_manage_tokens_clinic_id_id_key").on(t.clinicId, t.id),
    unique("booking_manage_tokens_clinic_id_token_digest_key").on(
      t.clinicId,
      t.tokenDigest,
    ),
    foreignKey({
      name: "booking_manage_tokens_clinic_id_appointment_id_fkey",
      columns: [t.clinicId, t.appointmentId],
      foreignColumns: [appointments.clinicId, appointments.id],
    }),
    index("booking_manage_tokens_appointment_idx")
      .on(t.clinicId, t.appointmentId, t.expiresAt.desc())
      .where(sql`${t.deletedAt} IS NULL`),
    index("booking_manage_tokens_appointment_fk_idx").on(
      t.clinicId,
      t.appointmentId,
    ),
    check(
      "booking_manage_tokens_digest_ck",
      sql`octet_length(${t.tokenDigest}) = 32`,
    ),
    check(
      "booking_manage_tokens_expiry_ck",
      sql`${t.expiresAt} > ${t.createdAt}`,
    ),
    check(
      "booking_manage_tokens_used_ck",
      sql`${t.usedAt} IS NULL OR ${t.usedAt} >= ${t.createdAt}`,
    ),
  ],
)
