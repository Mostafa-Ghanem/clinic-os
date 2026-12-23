import { sql } from "drizzle-orm"
import {
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core"
import { clinics } from "./locations.ts"
import { patients } from "./patients.ts"
import { visits } from "./visits.ts"

export type AllergySeverity = "mild" | "moderate" | "severe" | "unknown"
export type ConditionStatus = "active" | "resolved"
export type AttachmentKind = "image" | "radiology" | "lab" | "consent" | "other"

export interface ConsentItem {
  key: string
  accepted: boolean
}

export const icd10Codes = pgTable(
  "icd10_codes",
  {
    code: text("code").primaryKey(),
    labelEn: text("label_en").notNull(),
    labelAr: text("label_ar"),
    searchText: text("search_text").notNull(),
  },
  (table) => [
    index("icd10_codes_search_text_idx").on(
      sql`${table.searchText} text_pattern_ops`,
    ),
    check(
      "icd10_codes_code_ck",
      sql`${table.code} ~ '^[A-Z][0-9]{2}(\\.[A-Z0-9]{1,4})?$'`,
    ),
  ],
)

export const allergies = pgTable(
  "allergies",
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
    substanceCode: text("substance_code"),
    substanceText: text("substance_text").notNull(),
    reaction: text("reaction"),
    severity: text("severity").$type<AllergySeverity>().notNull(),
  },
  (table) => [
    unique("allergies_clinic_id_id_key").on(table.clinicId, table.id),
    foreignKey({
      name: "allergies_clinic_id_patient_id_fkey",
      columns: [table.clinicId, table.patientId],
      foreignColumns: [patients.clinicId, patients.id],
    }),
    index("allergies_clinic_id_patient_id_idx").on(
      table.clinicId,
      table.patientId,
    ),
    index("allergies_patient_history_idx")
      .on(table.clinicId, table.patientId, sql`${table.createdAt} DESC`)
      .where(sql`${table.deletedAt} IS NULL`),
    check(
      "allergies_substance_text_ck",
      sql`char_length(btrim(${table.substanceText})) >= 1`,
    ),
    check(
      "allergies_severity_ck",
      sql`${table.severity} IN ('mild', 'moderate', 'severe', 'unknown')`,
    ),
  ],
)

export const conditions = pgTable(
  "conditions",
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
    icd10Code: text("icd10_code").references(() => icd10Codes.code),
    text: text("text").notNull(),
    onsetDate: date("onset_date", { mode: "string" }),
    status: text("status").$type<ConditionStatus>().notNull(),
  },
  (table) => [
    unique("conditions_clinic_id_id_key").on(table.clinicId, table.id),
    foreignKey({
      name: "conditions_clinic_id_patient_id_fkey",
      columns: [table.clinicId, table.patientId],
      foreignColumns: [patients.clinicId, patients.id],
    }),
    index("conditions_clinic_id_patient_id_idx").on(
      table.clinicId,
      table.patientId,
    ),
    index("conditions_icd10_code_idx").on(table.icd10Code),
    index("conditions_patient_status_idx")
      .on(table.clinicId, table.patientId, table.status)
      .where(sql`${table.deletedAt} IS NULL`),
    check("conditions_text_ck", sql`char_length(btrim(${table.text})) >= 1`),
    check(
      "conditions_status_ck",
      sql`${table.status} IN ('active', 'resolved')`,
    ),
  ],
)

export const attachments = pgTable(
  "attachments",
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
    visitId: uuid("visit_id"),
    kind: text("kind").$type<AttachmentKind>().notNull(),
    storageKey: text("storage_key").notNull(),
    mime: text("mime").notNull(),
    size: integer("size").notNull(),
  },
  (table) => [
    unique("attachments_clinic_id_id_key").on(table.clinicId, table.id),
    unique("attachments_clinic_id_storage_key_key").on(
      table.clinicId,
      table.storageKey,
    ),
    unique("attachments_clinic_id_patient_id_id_key").on(
      table.clinicId,
      table.patientId,
      table.id,
    ),
    foreignKey({
      name: "attachments_clinic_id_patient_id_fkey",
      columns: [table.clinicId, table.patientId],
      foreignColumns: [patients.clinicId, patients.id],
    }),
    foreignKey({
      name: "attachments_clinic_id_patient_id_visit_id_fkey",
      columns: [table.clinicId, table.patientId, table.visitId],
      foreignColumns: [visits.clinicId, visits.patientId, visits.id],
    }),
    index("attachments_clinic_id_patient_id_visit_id_idx").on(
      table.clinicId,
      table.patientId,
      table.visitId,
    ),
    check(
      "attachments_kind_ck",
      sql`${table.kind} IN ('image', 'radiology', 'lab', 'consent', 'other')`,
    ),
    check("attachments_size_ck", sql`${table.size} BETWEEN 1 AND 20971520`),
  ],
)

export const consents = pgTable(
  "consents",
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
    version: integer("version").notNull(),
    itemsJson: jsonb("items_json").$type<ConsentItem[]>().notNull(),
    signedBy: text("signed_by").notNull(),
    guardianName: text("guardian_name"),
    signedAt: timestamp("signed_at", {
      withTimezone: true,
      mode: "string",
    }).notNull(),
    fileId: uuid("file_id"),
  },
  (table) => [
    unique("consents_clinic_id_id_key").on(table.clinicId, table.id),
    foreignKey({
      name: "consents_clinic_id_patient_id_fkey",
      columns: [table.clinicId, table.patientId],
      foreignColumns: [patients.clinicId, patients.id],
    }),
    foreignKey({
      name: "consents_clinic_id_patient_id_file_id_fkey",
      columns: [table.clinicId, table.patientId, table.fileId],
      foreignColumns: [
        attachments.clinicId,
        attachments.patientId,
        attachments.id,
      ],
    }),
    index("consents_clinic_id_patient_id_file_id_idx").on(
      table.clinicId,
      table.patientId,
      table.fileId,
    ),
    index("consents_patient_history_idx")
      .on(table.clinicId, table.patientId, sql`${table.signedAt} DESC`)
      .where(sql`${table.deletedAt} IS NULL`),
    check("consents_version_ck", sql`${table.version} >= 1`),
    check(
      "consents_items_json_ck",
      sql`jsonb_typeof(${table.itemsJson}) = 'array' AND jsonb_array_length(${table.itemsJson}) = 5`,
    ),
  ],
)
