import { sql } from "drizzle-orm"
import {
  check,
  date,
  foreignKey,
  index,
  integer,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core"
import { clinics } from "./locations.ts"
import { patients } from "./patients.ts"
import { visits } from "./visits.ts"

export type DrugInteractionSeverity = "mild" | "moderate" | "severe"

export const drugs = pgTable(
  "drugs",
  {
    id: uuid("id").primaryKey(),
    tradeNameAr: text("trade_name_ar").notNull(),
    tradeNameEn: text("trade_name_en"),
    form: text("form").notNull(),
    strength: text("strength").notNull(),
    manufacturer: text("manufacturer"),
    pricePiastres: integer("price_piastres"),
    edaRegNo: text("eda_reg_no").notNull(),
    searchText: text("search_text").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" })
      .notNull()
      .defaultNow(),
    deletedAt: timestamp("deleted_at", { withTimezone: true, mode: "string" }),
  },
  (table) => [
    unique("drugs_eda_reg_no_key").on(table.edaRegNo),
    index("drugs_search_text_idx")
      .on(sql`${table.searchText} text_pattern_ops`)
      .where(sql`${table.deletedAt} IS NULL`),
    check(
      "drugs_price_piastres_ck",
      sql`${table.pricePiastres} IS NULL OR ${table.pricePiastres} >= 0`,
    ),
  ],
)

export const drugIngredients = pgTable(
  "drug_ingredients",
  {
    drugId: uuid("drug_id")
      .notNull()
      .references(() => drugs.id),
    ingredientCode: text("ingredient_code").notNull(),
    amount: text("amount").notNull(),
  },
  (table) => [
    primaryKey({
      name: "drug_ingredients_pkey",
      columns: [table.drugId, table.ingredientCode],
    }),
    index("drug_ingredients_ingredient_code_idx").on(
      table.ingredientCode,
      table.drugId,
    ),
  ],
)

export const drugInteractions = pgTable(
  "drug_interactions",
  {
    ingredientA: text("ingredient_a").notNull(),
    ingredientB: text("ingredient_b").notNull(),
    severity: text("severity").$type<DrugInteractionSeverity>().notNull(),
    note: text("note").notNull(),
  },
  (table) => [
    primaryKey({
      name: "drug_interactions_pkey",
      columns: [table.ingredientA, table.ingredientB],
    }),
    check(
      "drug_interactions_severity_ck",
      sql`${table.severity} IN ('mild', 'moderate', 'severe')`,
    ),
    check(
      "drug_interactions_pair_order_ck",
      sql`${table.ingredientA} COLLATE "C" < ${table.ingredientB} COLLATE "C"`,
    ),
  ],
)

export const prescriptions = pgTable(
  "prescriptions",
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
    patientId: uuid("patient_id").notNull(),
    advice: text("advice"),
    nextVisitDate: date("next_visit_date", { mode: "string" }),
    printedAt: timestamp("printed_at", { withTimezone: true, mode: "string" }),
  },
  (table) => [
    unique("prescriptions_clinic_id_id_key").on(table.clinicId, table.id),
    unique("prescriptions_clinic_id_visit_id_key").on(
      table.clinicId,
      table.visitId,
    ),
    foreignKey({
      name: "prescriptions_clinic_id_patient_id_fkey",
      columns: [table.clinicId, table.patientId],
      foreignColumns: [patients.clinicId, patients.id],
    }),
    foreignKey({
      name: "prescriptions_clinic_id_patient_id_visit_id_fkey",
      columns: [table.clinicId, table.patientId, table.visitId],
      foreignColumns: [visits.clinicId, visits.patientId, visits.id],
    }),
    index("prescriptions_clinic_id_patient_id_visit_id_idx").on(
      table.clinicId,
      table.patientId,
      table.visitId,
    ),
  ],
)

export const prescriptionItems = pgTable(
  "prescription_items",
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
    prescriptionId: uuid("prescription_id").notNull(),
    drugId: uuid("drug_id").references(() => drugs.id),
    freeText: text("free_text"),
    dose: text("dose").notNull(),
    frequency: text("frequency").notNull(),
    duration: text("duration").notNull(),
    route: text("route"),
    position: smallint("position").notNull(),
  },
  (table) => [
    unique("prescription_items_clinic_id_id_key").on(table.clinicId, table.id),
    foreignKey({
      name: "prescription_items_clinic_id_prescription_id_fkey",
      columns: [table.clinicId, table.prescriptionId],
      foreignColumns: [prescriptions.clinicId, prescriptions.id],
    }),
    index("prescription_items_clinic_id_prescription_id_idx").on(
      table.clinicId,
      table.prescriptionId,
    ),
    index("prescription_items_drug_id_idx").on(table.drugId),
    uniqueIndex("prescription_items_position_uq")
      .on(table.clinicId, table.prescriptionId, table.position)
      .where(sql`${table.deletedAt} IS NULL`),
    check(
      "prescription_items_drug_source_ck",
      sql`(${table.drugId} IS NOT NULL AND ${table.freeText} IS NULL) OR (${table.drugId} IS NULL AND ${table.freeText} IS NOT NULL)`,
    ),
    check("prescription_items_position_ck", sql`${table.position} >= 1`),
  ],
)
