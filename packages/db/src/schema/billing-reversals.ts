import { desc, sql } from "drizzle-orm"
import {
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core"
import { cashboxSessions, charges, payments } from "./billing.ts"
import { clinics } from "./locations.ts"
import { patients } from "./patients.ts"
import { memberships } from "./staff.ts"

export const paymentRefunds = pgTable(
  "payment_refunds",
  {
    id: uuid("id").primaryKey(),
    clinicId: uuid("clinic_id")
      .notNull()
      .references(() => clinics.id),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" })
      .notNull()
      .defaultNow(),
    patientId: uuid("patient_id").notNull(),
    paymentId: uuid("payment_id").notNull(),
    cashboxSessionId: uuid("cashbox_session_id"),
    amountPiastres: integer("amount_piastres").notNull(),
    reason: text("reason").notNull(),
    createdBy: uuid("created_by").notNull(),
    requestKey: uuid("request_key").notNull(),
  },
  (table) => [
    unique("payment_refunds_clinic_id_id_key").on(table.clinicId, table.id),
    unique("payment_refunds_clinic_id_created_by_request_key_key").on(
      table.clinicId,
      table.createdBy,
      table.requestKey,
    ),
    foreignKey({
      name: "payment_refunds_clinic_id_patient_id_fkey",
      columns: [table.clinicId, table.patientId],
      foreignColumns: [patients.clinicId, patients.id],
    }),
    foreignKey({
      name: "payment_refunds_clinic_id_patient_id_payment_id_fkey",
      columns: [table.clinicId, table.patientId, table.paymentId],
      foreignColumns: [payments.clinicId, payments.patientId, payments.id],
    }),
    foreignKey({
      name: "payment_refunds_clinic_id_cashbox_session_id_fkey",
      columns: [table.clinicId, table.cashboxSessionId],
      foreignColumns: [cashboxSessions.clinicId, cashboxSessions.id],
    }),
    foreignKey({
      name: "payment_refunds_clinic_id_created_by_fkey",
      columns: [table.clinicId, table.createdBy],
      foreignColumns: [memberships.clinicId, memberships.userId],
    }),
    index("payment_refunds_clinic_id_patient_id_payment_id_idx").on(
      table.clinicId,
      table.patientId,
      table.paymentId,
    ),
    index("payment_refunds_clinic_id_cashbox_session_id_idx").on(
      table.clinicId,
      table.cashboxSessionId,
    ),
    index("payment_refunds_patient_history_idx").on(
      table.clinicId,
      table.patientId,
      desc(table.createdAt),
    ),
    check(
      "payment_refunds_amount_piastres_ck",
      sql`${table.amountPiastres} > 0`,
    ),
    check(
      "payment_refunds_reason_ck",
      sql`${table.reason} = btrim(${table.reason}) AND char_length(${table.reason}) BETWEEN 1 AND 300`,
    ),
  ],
)

export const chargeVoids = pgTable(
  "charge_voids",
  {
    id: uuid("id").primaryKey(),
    clinicId: uuid("clinic_id")
      .notNull()
      .references(() => clinics.id),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" })
      .notNull()
      .defaultNow(),
    patientId: uuid("patient_id").notNull(),
    chargeId: uuid("charge_id").notNull(),
    amountPiastres: integer("amount_piastres").notNull(),
    reason: text("reason").notNull(),
    createdBy: uuid("created_by").notNull(),
    requestKey: uuid("request_key").notNull(),
  },
  (table) => [
    unique("charge_voids_clinic_id_id_key").on(table.clinicId, table.id),
    unique("charge_voids_clinic_id_charge_id_key").on(
      table.clinicId,
      table.chargeId,
    ),
    unique("charge_voids_clinic_id_created_by_request_key_key").on(
      table.clinicId,
      table.createdBy,
      table.requestKey,
    ),
    foreignKey({
      name: "charge_voids_clinic_id_patient_id_fkey",
      columns: [table.clinicId, table.patientId],
      foreignColumns: [patients.clinicId, patients.id],
    }),
    foreignKey({
      name: "charge_voids_clinic_id_patient_id_charge_id_fkey",
      columns: [table.clinicId, table.patientId, table.chargeId],
      foreignColumns: [charges.clinicId, charges.patientId, charges.id],
    }),
    foreignKey({
      name: "charge_voids_clinic_id_created_by_fkey",
      columns: [table.clinicId, table.createdBy],
      foreignColumns: [memberships.clinicId, memberships.userId],
    }),
    index("charge_voids_clinic_id_patient_id_charge_id_idx").on(
      table.clinicId,
      table.patientId,
      table.chargeId,
    ),
    index("charge_voids_patient_history_idx").on(
      table.clinicId,
      table.patientId,
      desc(table.createdAt),
    ),
    check("charge_voids_amount_piastres_ck", sql`${table.amountPiastres} >= 0`),
    check(
      "charge_voids_reason_ck",
      sql`${table.reason} = btrim(${table.reason}) AND char_length(${table.reason}) BETWEEN 1 AND 300`,
    ),
  ],
)
