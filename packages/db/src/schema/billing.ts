import { desc, sql } from "drizzle-orm"
import {
  bigint,
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core"
import { branches, clinics } from "./locations.ts"
import { patients } from "./patients.ts"
import { appointments } from "./scheduling.ts"
import { services } from "./services.ts"
import { memberships } from "./staff.ts"

export type PaymentMethod = "cash" | "card" | "transfer" | "wallet" | "instapay"

export const charges = pgTable(
  "charges",
  {
    id: uuid("id").primaryKey(),
    clinicId: uuid("clinic_id")
      .notNull()
      .references(() => clinics.id),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" })
      .notNull()
      .defaultNow(),
    patientId: uuid("patient_id").notNull(),
    appointmentId: uuid("appointment_id"),
    serviceId: uuid("service_id").notNull(),
    amountPiastres: integer("amount_piastres").notNull(),
    discountPiastres: integer("discount_piastres").notNull().default(0),
    createdBy: uuid("created_by").notNull(),
    requestKey: uuid("request_key").notNull(),
  },
  (table) => [
    unique("charges_clinic_id_id_key").on(table.clinicId, table.id),
    unique("charges_clinic_id_patient_id_id_key").on(
      table.clinicId,
      table.patientId,
      table.id,
    ),
    unique("charges_clinic_id_created_by_request_key_key").on(
      table.clinicId,
      table.createdBy,
      table.requestKey,
    ),
    foreignKey({
      name: "charges_clinic_id_patient_id_fkey",
      columns: [table.clinicId, table.patientId],
      foreignColumns: [patients.clinicId, patients.id],
    }),
    foreignKey({
      name: "charges_clinic_id_patient_id_appointment_id_fkey",
      columns: [table.clinicId, table.patientId, table.appointmentId],
      foreignColumns: [
        appointments.clinicId,
        appointments.patientId,
        appointments.id,
      ],
    }),
    foreignKey({
      name: "charges_clinic_id_service_id_fkey",
      columns: [table.clinicId, table.serviceId],
      foreignColumns: [services.clinicId, services.id],
    }),
    foreignKey({
      name: "charges_clinic_id_created_by_fkey",
      columns: [table.clinicId, table.createdBy],
      foreignColumns: [memberships.clinicId, memberships.userId],
    }),
    index("charges_clinic_id_patient_id_appointment_id_idx").on(
      table.clinicId,
      table.patientId,
      table.appointmentId,
    ),
    index("charges_clinic_id_service_id_idx").on(
      table.clinicId,
      table.serviceId,
    ),
    index("charges_appointment_service_idx")
      .on(table.clinicId, table.appointmentId, table.serviceId)
      .where(sql`${table.appointmentId} IS NOT NULL`),
    index("charges_patient_history_idx").on(
      table.clinicId,
      table.patientId,
      desc(table.createdAt),
    ),
    check(
      "charges_discount_ck",
      sql`${table.amountPiastres} >= 0 AND ${table.discountPiastres} >= 0 AND ${table.discountPiastres} <= ${table.amountPiastres}`,
    ),
  ],
)

export const cashboxSessions = pgTable(
  "cashbox_sessions",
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
    branchId: uuid("branch_id").notNull(),
    userId: uuid("user_id").notNull(),
    openedAt: timestamp("opened_at", {
      withTimezone: true,
      mode: "string",
    }).notNull(),
    closedAt: timestamp("closed_at", { withTimezone: true, mode: "string" }),
    openingPiastres: integer("opening_piastres").notNull().default(0),
    expectedPiastres: bigint("expected_piastres", { mode: "number" }),
    countedPiastres: integer("counted_piastres"),
    closedBy: uuid("closed_by"),
  },
  (table) => [
    unique("cashbox_sessions_clinic_id_id_key").on(table.clinicId, table.id),
    unique("cashbox_sessions_clinic_id_branch_id_id_key").on(
      table.clinicId,
      table.branchId,
      table.id,
    ),
    foreignKey({
      name: "cashbox_sessions_clinic_id_branch_id_fkey",
      columns: [table.clinicId, table.branchId],
      foreignColumns: [branches.clinicId, branches.id],
    }),
    foreignKey({
      name: "cashbox_sessions_clinic_id_user_id_fkey",
      columns: [table.clinicId, table.userId],
      foreignColumns: [memberships.clinicId, memberships.userId],
    }),
    foreignKey({
      name: "cashbox_sessions_clinic_id_closed_by_fkey",
      columns: [table.clinicId, table.closedBy],
      foreignColumns: [memberships.clinicId, memberships.userId],
    }),
    index("cashbox_sessions_clinic_id_user_id_idx").on(
      table.clinicId,
      table.userId,
    ),
    index("cashbox_sessions_clinic_id_closed_by_idx").on(
      table.clinicId,
      table.closedBy,
    ),
    uniqueIndex("cashbox_sessions_open_drawer_uq")
      .on(table.clinicId, table.branchId, table.userId)
      .where(sql`${table.deletedAt} IS NULL AND ${table.closedAt} IS NULL`),
    index("cashbox_sessions_branch_history_idx")
      .on(table.clinicId, table.branchId, desc(table.openedAt))
      .where(sql`${table.deletedAt} IS NULL`),
    check(
      "cashbox_sessions_opening_piastres_ck",
      sql`${table.openingPiastres} >= 0`,
    ),
    check(
      "cashbox_sessions_counted_piastres_ck",
      sql`${table.countedPiastres} IS NULL OR ${table.countedPiastres} >= 0`,
    ),
    check(
      "cashbox_sessions_state_ck",
      sql`(${table.closedAt} IS NULL AND ${table.expectedPiastres} IS NULL AND ${table.countedPiastres} IS NULL AND ${table.closedBy} IS NULL) OR (${table.closedAt} IS NOT NULL AND ${table.closedAt} >= ${table.openedAt} AND ${table.expectedPiastres} IS NOT NULL AND ${table.countedPiastres} IS NOT NULL AND ${table.closedBy} IS NOT NULL)`,
    ),
  ],
)

export const payments = pgTable(
  "payments",
  {
    id: uuid("id").primaryKey(),
    clinicId: uuid("clinic_id")
      .notNull()
      .references(() => clinics.id),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" })
      .notNull()
      .defaultNow(),
    patientId: uuid("patient_id").notNull(),
    branchId: uuid("branch_id").notNull(),
    chargeId: uuid("charge_id"),
    cashboxSessionId: uuid("cashbox_session_id"),
    amountPiastres: integer("amount_piastres").notNull(),
    method: text("method").$type<PaymentMethod>().notNull(),
    reference: text("reference"),
    receivedBy: uuid("received_by"),
    receiptNo: text("receipt_no").notNull(),
    requestKey: uuid("request_key"),
  },
  (table) => [
    unique("payments_clinic_id_id_key").on(table.clinicId, table.id),
    unique("payments_clinic_id_receipt_no_key").on(
      table.clinicId,
      table.receiptNo,
    ),
    unique("payments_clinic_id_patient_id_id_key").on(
      table.clinicId,
      table.patientId,
      table.id,
    ),
    unique("payments_clinic_id_received_by_request_key_key").on(
      table.clinicId,
      table.receivedBy,
      table.requestKey,
    ),
    foreignKey({
      name: "payments_clinic_id_patient_id_fkey",
      columns: [table.clinicId, table.patientId],
      foreignColumns: [patients.clinicId, patients.id],
    }),
    foreignKey({
      name: "payments_clinic_id_branch_id_fkey",
      columns: [table.clinicId, table.branchId],
      foreignColumns: [branches.clinicId, branches.id],
    }),
    foreignKey({
      name: "payments_clinic_id_branch_id_cashbox_session_id_fkey",
      columns: [table.clinicId, table.branchId, table.cashboxSessionId],
      foreignColumns: [
        cashboxSessions.clinicId,
        cashboxSessions.branchId,
        cashboxSessions.id,
      ],
    }),
    foreignKey({
      name: "payments_clinic_id_patient_id_charge_id_fkey",
      columns: [table.clinicId, table.patientId, table.chargeId],
      foreignColumns: [charges.clinicId, charges.patientId, charges.id],
    }),
    foreignKey({
      name: "payments_clinic_id_received_by_fkey",
      columns: [table.clinicId, table.receivedBy],
      foreignColumns: [memberships.clinicId, memberships.userId],
    }),
    index("payments_clinic_id_branch_id_cashbox_session_id_idx").on(
      table.clinicId,
      table.branchId,
      table.cashboxSessionId,
    ),
    index("payments_clinic_id_patient_id_charge_id_idx").on(
      table.clinicId,
      table.patientId,
      table.chargeId,
    ),
    index("payments_patient_history_idx").on(
      table.clinicId,
      table.patientId,
      desc(table.createdAt),
    ),
    index("payments_branch_history_idx").on(
      table.clinicId,
      table.branchId,
      table.createdAt,
    ),
    check("payments_amount_piastres_ck", sql`${table.amountPiastres} > 0`),
    check(
      "payments_method_ck",
      sql`${table.method} IN ('cash', 'card', 'transfer', 'wallet', 'instapay')`,
    ),
    check(
      "payments_method_cashbox_ck",
      sql`(${table.method} = 'cash' AND ${table.cashboxSessionId} IS NOT NULL AND ${table.receivedBy} IS NOT NULL) OR (${table.method} <> 'cash' AND ${table.cashboxSessionId} IS NULL)`,
    ),
    check(
      "payments_request_key_actor_ck",
      sql`${table.requestKey} IS NULL OR ${table.receivedBy} IS NOT NULL`,
    ),
  ],
)

export const expenses = pgTable(
  "expenses",
  {
    id: uuid("id").primaryKey(),
    clinicId: uuid("clinic_id")
      .notNull()
      .references(() => clinics.id),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" })
      .notNull()
      .defaultNow(),
    cashboxSessionId: uuid("cashbox_session_id").notNull(),
    category: text("category").notNull(),
    amountPiastres: integer("amount_piastres").notNull(),
    note: text("note"),
    createdBy: uuid("created_by").notNull(),
    requestKey: uuid("request_key").notNull(),
  },
  (table) => [
    unique("expenses_clinic_id_id_key").on(table.clinicId, table.id),
    unique("expenses_clinic_id_created_by_request_key_key").on(
      table.clinicId,
      table.createdBy,
      table.requestKey,
    ),
    foreignKey({
      name: "expenses_clinic_id_cashbox_session_id_fkey",
      columns: [table.clinicId, table.cashboxSessionId],
      foreignColumns: [cashboxSessions.clinicId, cashboxSessions.id],
    }),
    foreignKey({
      name: "expenses_clinic_id_created_by_fkey",
      columns: [table.clinicId, table.createdBy],
      foreignColumns: [memberships.clinicId, memberships.userId],
    }),
    index("expenses_cashbox_history_idx").on(
      table.clinicId,
      table.cashboxSessionId,
      table.createdAt,
    ),
    check("expenses_amount_piastres_ck", sql`${table.amountPiastres} > 0`),
  ],
)
