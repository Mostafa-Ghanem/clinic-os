import { sql } from "drizzle-orm"
import {
  check,
  foreignKey,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core"
import { digest } from "./booking-phone-challenges.ts"
import { clinics } from "./locations.ts"
import { appointments } from "./scheduling.ts"
import { memberships } from "./staff.ts"

export type PrevisitStatus =
  "issued" | "submitted" | "accepted" | "rejected" | "revoked"

const instant = (name: string) =>
  timestamp(name, { withTimezone: true, mode: "string" })

export const previsitForms = pgTable(
  "previsit_forms",
  {
    id: uuid("id").primaryKey(),
    clinicId: uuid("clinic_id")
      .notNull()
      .references(() => clinics.id),
    createdAt: instant("created_at").notNull().defaultNow(),
    updatedAt: instant("updated_at").notNull().defaultNow(),
    appointmentId: uuid("appointment_id").notNull(),
    patientId: uuid("patient_id").notNull(),
    tokenDigest: digest("token_digest").notNull(),
    expiresAt: instant("expires_at").notNull(),
    createdBy: uuid("created_by").notNull(),
    status: text("status").$type<PrevisitStatus>().notNull().default("issued"),
    answers: jsonb("answers").$type<Record<string, unknown>>(),
    submittedAt: instant("submitted_at"),
    reviewedAt: instant("reviewed_at"),
    reviewedBy: uuid("reviewed_by"),
  },
  (t) => [
    unique("previsit_forms_clinic_id_id_key").on(t.clinicId, t.id),
    unique("previsit_forms_clinic_id_token_digest_key").on(
      t.clinicId,
      t.tokenDigest,
    ),
    foreignKey({
      name: "previsit_forms_appointment_fkey",
      columns: [t.clinicId, t.patientId, t.appointmentId],
      foreignColumns: [
        appointments.clinicId,
        appointments.patientId,
        appointments.id,
      ],
    }),
    foreignKey({
      name: "previsit_forms_created_by_fkey",
      columns: [t.clinicId, t.createdBy],
      foreignColumns: [memberships.clinicId, memberships.userId],
    }),
    foreignKey({
      name: "previsit_forms_reviewed_by_fkey",
      columns: [t.clinicId, t.reviewedBy],
      foreignColumns: [memberships.clinicId, memberships.userId],
    }),
    uniqueIndex("previsit_forms_open_uq")
      .on(t.clinicId, t.appointmentId)
      .where(sql`${t.status} IN ('issued', 'submitted')`),
    index("previsit_forms_appointment_fk_idx").on(
      t.clinicId,
      t.patientId,
      t.appointmentId,
    ),
    index("previsit_forms_pending_idx")
      .on(t.clinicId, t.submittedAt)
      .where(sql`${t.status} = 'submitted'`),
    check("previsit_forms_digest_ck", sql`octet_length(${t.tokenDigest}) = 32`),
    check("previsit_forms_expiry_ck", sql`${t.expiresAt} > ${t.createdAt}`),
    check(
      "previsit_forms_status_ck",
      sql`${t.status} IN ('issued', 'submitted', 'accepted', 'rejected', 'revoked')`,
    ),
  ],
)
