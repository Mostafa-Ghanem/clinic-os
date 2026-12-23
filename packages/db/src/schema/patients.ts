import { sql } from "drizzle-orm"
import {
  check,
  date,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core"
import { clinics } from "./locations.ts"

export type PatientSex = "female" | "male" | "unknown"
export type BloodGroup = "A+" | "A-" | "B+" | "B-" | "AB+" | "AB-" | "O+" | "O-"
export type AllergyStatus = "unknown" | "none_known" | "recorded"

export interface EmergencyContact {
  name: string
  phoneE164: string
}

export const patients = pgTable(
  "patients",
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
    fullName: text("full_name").notNull(),
    fullNameNormalized: text("full_name_normalized").notNull(),
    sex: text("sex").$type<PatientSex>().notNull(),
    birthDate: date("birth_date", { mode: "string" }),
    phoneE164: text("phone_e164"),
    nationalId: text("national_id"),
    address: text("address"),
    bloodGroup: text("blood_group").$type<BloodGroup>(),
    emergencyContact: jsonb("emergency_contact").$type<EmergencyContact>(),
    allergyStatus: text("allergy_status")
      .$type<AllergyStatus>()
      .notNull()
      .default("unknown"),
  },
  (table) => [
    unique("patients_clinic_id_id_key").on(table.clinicId, table.id),
    index("patients_name_search_idx")
      .on(
        table.clinicId,
        sql`${table.fullNameNormalized} text_pattern_ops`,
        table.id,
      )
      .where(sql`${table.deletedAt} IS NULL`),
    index("patients_phone_idx")
      .on(table.clinicId, table.phoneE164)
      .where(sql`${table.deletedAt} IS NULL`),
    uniqueIndex("patients_national_id_uq")
      .on(table.clinicId, table.nationalId)
      .where(
        sql`${table.deletedAt} IS NULL AND ${table.nationalId} IS NOT NULL`,
      ),
    check(
      "patients_full_name_ck",
      sql`char_length(btrim(${table.fullName})) BETWEEN 1 AND 160`,
    ),
    check(
      "patients_full_name_normalized_ck",
      sql`char_length(btrim(${table.fullNameNormalized})) >= 1`,
    ),
    check(
      "patients_sex_ck",
      sql`${table.sex} IN ('female', 'male', 'unknown')`,
    ),
    check(
      "patients_phone_e164_ck",
      sql`${table.phoneE164} ~ '^[+]20(10|11|12|15)[0-9]{8}$'`,
    ),
    check(
      "patients_national_id_ck",
      sql`${table.nationalId} IS NULL OR ${table.nationalId} ~ '^[0-9]{14}$'`,
    ),
    check(
      "patients_blood_group_ck",
      sql`${table.bloodGroup} IN ('A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-')`,
    ),
    check(
      "patients_emergency_contact_ck",
      sql`${table.emergencyContact} IS NULL OR jsonb_typeof(${table.emergencyContact}) = 'object'`,
    ),
    check(
      "patients_allergy_status_ck",
      sql`${table.allergyStatus} IN ('unknown', 'none_known', 'recorded')`,
    ),
  ],
)
