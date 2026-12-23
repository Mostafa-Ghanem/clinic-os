import { desc, sql } from "drizzle-orm"
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core"
import { clinics } from "./locations.ts"
import { providers } from "./staff.ts"

export type ServiceKind = "consultation" | "follow_up" | "procedure"

export const services = pgTable(
  "services",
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
    nameAr: text("name_ar").notNull(),
    nameEn: text("name_en"),
    kind: text("kind").$type<ServiceKind>().notNull(),
    durationMin: smallint("duration_min").notNull(),
    pricePiastres: integer("price_piastres").notNull(),
    onlineVisible: boolean("online_visible").notNull().default(false),
  },
  (table) => [
    unique("services_clinic_id_id_key").on(table.clinicId, table.id),
    uniqueIndex("services_name_uq")
      .on(table.clinicId, table.nameAr)
      .where(sql`${table.deletedAt} IS NULL`),
    index("services_active_list_idx")
      .on(table.clinicId, desc(table.createdAt), desc(table.id))
      .where(sql`${table.deletedAt} IS NULL`),
    check(
      "services_name_ar_ck",
      sql`char_length(btrim(${table.nameAr})) BETWEEN 1 AND 120`,
    ),
    check(
      "services_name_en_ck",
      sql`${table.nameEn} IS NULL OR char_length(btrim(${table.nameEn})) BETWEEN 1 AND 120`,
    ),
    check(
      "services_kind_ck",
      sql`${table.kind} IN ('consultation', 'follow_up', 'procedure')`,
    ),
    check(
      "services_duration_min_ck",
      sql`${table.durationMin} BETWEEN 5 AND 240 AND ${table.durationMin} % 5 = 0`,
    ),
    check("services_price_piastres_ck", sql`${table.pricePiastres} >= 0`),
  ],
)

export const serviceProviders = pgTable(
  "service_providers",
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
    serviceId: uuid("service_id").notNull(),
    providerId: uuid("provider_id").notNull(),
  },
  (table) => [
    unique("service_providers_clinic_id_id_key").on(table.clinicId, table.id),
    unique("service_providers_clinic_id_service_id_provider_id_key").on(
      table.clinicId,
      table.serviceId,
      table.providerId,
    ),
    foreignKey({
      name: "service_providers_clinic_id_service_id_fkey",
      columns: [table.clinicId, table.serviceId],
      foreignColumns: [services.clinicId, services.id],
    }),
    foreignKey({
      name: "service_providers_clinic_id_provider_id_fkey",
      columns: [table.clinicId, table.providerId],
      foreignColumns: [providers.clinicId, providers.id],
    }),
    index("service_providers_clinic_id_provider_id_idx").on(
      table.clinicId,
      table.providerId,
    ),
    index("service_providers_provider_lookup_idx")
      .on(table.clinicId, table.providerId, table.serviceId)
      .where(sql`${table.deletedAt} IS NULL`),
  ],
)
