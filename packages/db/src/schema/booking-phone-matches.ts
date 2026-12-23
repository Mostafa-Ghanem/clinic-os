import { sql } from "drizzle-orm"
import {
  check,
  foreignKey,
  index,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core"
import { clinics } from "./locations.ts"
import { patients } from "./patients.ts"
import { appointments } from "./scheduling.ts"

export const bookingPhoneMatches = pgTable(
  "booking_phone_matches",
  {
    id: uuid("id").primaryKey(),
    clinicId: uuid("clinic_id")
      .notNull()
      .references(() => clinics.id),
    appointmentId: uuid("appointment_id").notNull(),
    newPatientId: uuid("new_patient_id").notNull(),
    matchedPatientId: uuid("matched_patient_id").notNull(),
    status: text("status")
      .$type<"pending" | "linked" | "dismissed">()
      .notNull()
      .default("pending"),
    resolvedBy: uuid("resolved_by"),
    resolvedAt: timestamp("resolved_at", {
      withTimezone: true,
      mode: "string",
    }),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    unique("booking_phone_matches_clinic_id_id_key").on(t.clinicId, t.id),
    unique("booking_phone_matches_unique_match").on(
      t.clinicId,
      t.appointmentId,
      t.matchedPatientId,
    ),
    index("booking_phone_matches_pending_idx")
      .on(t.clinicId, t.status, t.createdAt)
      .where(sql`${t.status} = 'pending'`),
    foreignKey({
      name: "booking_phone_matches_appointment_fkey",
      columns: [t.clinicId, t.appointmentId],
      foreignColumns: [appointments.clinicId, appointments.id],
    }),
    foreignKey({
      name: "booking_phone_matches_new_patient_fkey",
      columns: [t.clinicId, t.newPatientId],
      foreignColumns: [patients.clinicId, patients.id],
    }),
    foreignKey({
      name: "booking_phone_matches_matched_patient_fkey",
      columns: [t.clinicId, t.matchedPatientId],
      foreignColumns: [patients.clinicId, patients.id],
    }),
    check(
      "booking_phone_matches_distinct_ck",
      sql`${t.newPatientId} <> ${t.matchedPatientId}`,
    ),
    check(
      "booking_phone_matches_status_ck",
      sql`${t.status} IN ('pending', 'linked', 'dismissed')`,
    ),
    check(
      "booking_phone_matches_resolved_ck",
      sql`(${t.status} = 'pending' AND ${t.resolvedAt} IS NULL AND ${t.resolvedBy} IS NULL) OR (${t.status} <> 'pending' AND ${t.resolvedAt} IS NOT NULL AND ${t.resolvedBy} IS NOT NULL)`,
    ),
  ],
)
