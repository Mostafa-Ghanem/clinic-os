import { sql } from "drizzle-orm"
import {
  boolean,
  check,
  foreignKey,
  integer,
  numeric,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core"

export const clinics = pgTable(
  "clinics",
  {
    id: uuid("id").primaryKey(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" })
      .notNull()
      .defaultNow(),
    deletedAt: timestamp("deleted_at", { withTimezone: true, mode: "string" }),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    specialtyCodes: text("specialty_codes")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    currency: text("currency").notNull().default("EGP"),
    countryCode: text("country_code").notNull().default("EG"),
    logoUrl: text("logo_url"),
    publicBio: text("public_bio"),
    published: boolean("published").notNull().default(false),
    bookingMode: text("booking_mode")
      .$type<"instant" | "approval">()
      .notNull()
      .default("instant"),
    depositPiastres: integer("deposit_piastres").notNull().default(0),
    remindersEnabled: boolean("reminders_enabled").notNull().default(false),
    reminderChannel: text("reminder_channel")
      .$type<"chat" | "sms">()
      .notNull()
      .default("chat"),
    smsFallback: boolean("sms_fallback").notNull().default(false),
  },
  (table) => [
    unique("clinics_slug_key").on(table.slug),
    check(
      "clinics_slug_ck",
      sql`${table.slug} ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND char_length(${table.slug}) BETWEEN 3 AND 63`,
    ),
    check("clinics_currency_ck", sql`${table.currency} = 'EGP'`),
    check("clinics_country_code_ck", sql`${table.countryCode} = 'EG'`),
    check(
      "clinics_name_ck",
      sql`char_length(btrim(${table.name})) BETWEEN 1 AND 120`,
    ),
    check(
      "clinics_specialty_codes_ck",
      sql`array_position(${table.specialtyCodes}, NULL) IS NULL`,
    ),
    check(
      "clinics_booking_mode_ck",
      sql`${table.bookingMode} IN ('instant', 'approval')`,
    ),
    check("clinics_deposit_piastres_ck", sql`${table.depositPiastres} >= 0`),
    check(
      "clinics_reminder_channel_ck",
      sql`${table.reminderChannel} IN ('chat','sms')`,
    ),
  ],
)

export const branches = pgTable(
  "branches",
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
    name: text("name").notNull(),
    address: text("address"),
    phone: text("phone"),
    latitude: numeric("latitude", { precision: 9, scale: 6 }),
    longitude: numeric("longitude", { precision: 9, scale: 6 }),
  },
  (table) => [
    unique("branches_clinic_id_id_key").on(table.clinicId, table.id),
    unique("branches_clinic_id_name_key").on(table.clinicId, table.name),
    check(
      "branches_phone_ck",
      sql`${table.phone} ~ '^[+]20(10|11|12|15)[0-9]{8}$'`,
    ),
    check(
      "branches_coordinates_ck",
      sql`(${table.latitude} IS NULL AND ${table.longitude} IS NULL) OR (${table.latitude} IS NOT NULL AND ${table.longitude} IS NOT NULL AND ${table.latitude} BETWEEN -90 AND 90 AND ${table.longitude} BETWEEN -180 AND 180)`,
    ),
  ],
)

export const rooms = pgTable(
  "rooms",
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
    name: text("name").notNull(),
    kind: text("kind")
      .$type<"consultation" | "procedure" | "other">()
      .notNull(),
  },
  (table) => [
    unique("rooms_clinic_id_id_key").on(table.clinicId, table.id),
    unique("rooms_clinic_id_branch_id_name_key").on(
      table.clinicId,
      table.branchId,
      table.name,
    ),
    unique("rooms_clinic_id_branch_id_id_key").on(
      table.clinicId,
      table.branchId,
      table.id,
    ),
    foreignKey({
      name: "rooms_clinic_id_branch_id_fkey",
      columns: [table.clinicId, table.branchId],
      foreignColumns: [branches.clinicId, branches.id],
    }),
    check(
      "rooms_kind_ck",
      sql`${table.kind} IN ('consultation', 'procedure', 'other')`,
    ),
  ],
)
