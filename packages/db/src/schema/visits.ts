import { sql } from "drizzle-orm"
import {
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core"
import { clinics } from "./locations.ts"
import { icd10Codes } from "./patient-records.ts"
import { patients } from "./patients.ts"
import { appointments } from "./scheduling.ts"
import { memberships, providers } from "./staff.ts"

export const visits = pgTable(
  "visits",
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
    patientId: uuid("patient_id").notNull(),
    appointmentId: uuid("appointment_id"),
    providerId: uuid("provider_id").notNull(),
    complaint: text("complaint"),
    history: text("history"),
    exam: text("exam"),
    plan: text("plan"),
    nextVisitDate: date("next_visit_date", { mode: "string" }),
    customJson: jsonb("custom_json")
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    version: integer("version").notNull().default(1),
  },
  (table) => [
    unique("visits_clinic_id_id_key").on(table.clinicId, table.id),
    unique("visits_clinic_id_patient_id_id_key").on(
      table.clinicId,
      table.patientId,
      table.id,
    ),
    foreignKey({
      name: "visits_clinic_id_patient_id_fkey",
      columns: [table.clinicId, table.patientId],
      foreignColumns: [patients.clinicId, patients.id],
    }),
    foreignKey({
      name: "visits_clinic_id_patient_id_appointment_id_fkey",
      columns: [table.clinicId, table.patientId, table.appointmentId],
      foreignColumns: [
        appointments.clinicId,
        appointments.patientId,
        appointments.id,
      ],
    }),
    foreignKey({
      name: "visits_clinic_id_provider_id_fkey",
      columns: [table.clinicId, table.providerId],
      foreignColumns: [providers.clinicId, providers.id],
    }),
    index("visits_clinic_id_patient_id_appointment_id_idx").on(
      table.clinicId,
      table.patientId,
      table.appointmentId,
    ),
    index("visits_clinic_id_provider_id_idx").on(
      table.clinicId,
      table.providerId,
    ),
    uniqueIndex("visits_appointment_uq")
      .on(table.clinicId, table.appointmentId)
      .where(
        sql`${table.deletedAt} IS NULL AND ${table.appointmentId} IS NOT NULL`,
      ),
    index("visits_patient_history_idx")
      .on(table.clinicId, table.patientId, sql`${table.createdAt} DESC`)
      .where(sql`${table.deletedAt} IS NULL`),
    check(
      "visits_custom_json_ck",
      sql`jsonb_typeof(${table.customJson}) = 'object'`,
    ),
    check("visits_version_ck", sql`${table.version} >= 1`),
  ],
)

export const vitals = pgTable(
  "vitals",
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
    visitId: uuid("visit_id").notNull(),
    bpSys: smallint("bp_sys"),
    bpDia: smallint("bp_dia"),
    pulse: smallint("pulse"),
    tempC: numeric("temp_c", { precision: 4, scale: 1 }),
    spo2: smallint("spo2"),
    weightKg: numeric("weight_kg", { precision: 6, scale: 2 }),
    heightCm: numeric("height_cm", { precision: 4, scale: 1 }),
  },
  (table) => [
    unique("vitals_clinic_id_id_key").on(table.clinicId, table.id),
    unique("vitals_clinic_id_visit_id_key").on(table.clinicId, table.visitId),
    foreignKey({
      name: "vitals_clinic_id_visit_id_fkey",
      columns: [table.clinicId, table.visitId],
      foreignColumns: [visits.clinicId, visits.id],
    }),
    check(
      "vitals_bp_sys_ck",
      sql`${table.bpSys} IS NULL OR ${table.bpSys} BETWEEN 30 AND 300`,
    ),
    check(
      "vitals_bp_dia_ck",
      sql`${table.bpDia} IS NULL OR ${table.bpDia} BETWEEN 15 AND 200`,
    ),
    check(
      "vitals_bp_order_ck",
      sql`${table.bpSys} IS NULL OR ${table.bpDia} IS NULL OR ${table.bpSys} >= ${table.bpDia}`,
    ),
    check(
      "vitals_pulse_ck",
      sql`${table.pulse} IS NULL OR ${table.pulse} BETWEEN 10 AND 300`,
    ),
    check(
      "vitals_temp_c_ck",
      sql`${table.tempC} IS NULL OR ${table.tempC} BETWEEN 20 AND 50`,
    ),
    check(
      "vitals_spo2_ck",
      sql`${table.spo2} IS NULL OR ${table.spo2} BETWEEN 0 AND 100`,
    ),
    check(
      "vitals_weight_kg_ck",
      sql`${table.weightKg} IS NULL OR ${table.weightKg} BETWEEN 0.10 AND 700`,
    ),
    check(
      "vitals_height_cm_ck",
      sql`${table.heightCm} IS NULL OR ${table.heightCm} BETWEEN 10 AND 300`,
    ),
  ],
)

export const visitDiagnoses = pgTable(
  "visit_diagnoses",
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
    visitId: uuid("visit_id").notNull(),
    icd10Code: text("icd10_code").references(() => icd10Codes.code),
    text: text("text").notNull(),
    isPrimary: boolean("is_primary").notNull().default(false),
  },
  (table) => [
    unique("visit_diagnoses_clinic_id_id_key").on(table.clinicId, table.id),
    foreignKey({
      name: "visit_diagnoses_clinic_id_visit_id_fkey",
      columns: [table.clinicId, table.visitId],
      foreignColumns: [visits.clinicId, visits.id],
    }),
    index("visit_diagnoses_clinic_id_visit_id_idx").on(
      table.clinicId,
      table.visitId,
    ),
    index("visit_diagnoses_icd10_code_idx").on(table.icd10Code),
    uniqueIndex("visit_diagnoses_primary_uq")
      .on(table.clinicId, table.visitId)
      .where(sql`${table.deletedAt} IS NULL AND ${table.isPrimary}`),
    check(
      "visit_diagnoses_text_ck",
      sql`char_length(btrim(${table.text})) >= 1`,
    ),
  ],
)

export const visitRevisions = pgTable(
  "visit_revisions",
  {
    id: uuid("id").primaryKey(),
    clinicId: uuid("clinic_id")
      .notNull()
      .references(() => clinics.id),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" })
      .notNull()
      .defaultNow(),
    visitId: uuid("visit_id").notNull(),
    version: integer("version").notNull(),
    snapshotJson: jsonb("snapshot_json")
      .$type<Record<string, unknown>>()
      .notNull(),
    actorId: uuid("actor_id").notNull(),
  },
  (table) => [
    unique("visit_revisions_clinic_id_id_key").on(table.clinicId, table.id),
    unique("visit_revisions_clinic_id_visit_id_version_key").on(
      table.clinicId,
      table.visitId,
      table.version,
    ),
    foreignKey({
      name: "visit_revisions_clinic_id_visit_id_fkey",
      columns: [table.clinicId, table.visitId],
      foreignColumns: [visits.clinicId, visits.id],
    }),
    foreignKey({
      name: "visit_revisions_clinic_id_actor_id_fkey",
      columns: [table.clinicId, table.actorId],
      foreignColumns: [memberships.clinicId, memberships.userId],
    }),
    index("visit_revisions_clinic_id_actor_id_idx").on(
      table.clinicId,
      table.actorId,
    ),
    check("visit_revisions_version_ck", sql`${table.version} >= 1`),
    check(
      "visit_revisions_snapshot_json_ck",
      sql`jsonb_typeof(${table.snapshotJson}) = 'object'`,
    ),
  ],
)
