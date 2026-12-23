import { sql } from "drizzle-orm"
import {
  boolean,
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

export const users = pgTable(
  "users",
  {
    id: uuid("id").primaryKey(),
    name: text("name").notNull(),
    email: text("email").notNull(),
    emailVerified: boolean("email_verified").notNull().default(false),
    image: text("image"),
    locale: text("locale").$type<"ar" | "en">().notNull().default("ar"),
    phone: text("phone"),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("users_email_key").on(table.email),
    check(
      "users_email_ck",
      sql`${table.email} = lower(btrim(${table.email})) AND char_length(${table.email}) BETWEEN 3 AND 254`,
    ),
    check("users_locale_ck", sql`${table.locale} IN ('ar', 'en')`),
    check(
      "users_phone_ck",
      sql`${table.phone} ~ '^[+]20(10|11|12|15)[0-9]{8}$'`,
    ),
  ],
)

export type MembershipRole =
  "owner" | "doctor" | "secretary" | "nurse" | "accountant" | "branch_manager"

export const memberships = pgTable(
  "memberships",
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
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    role: text("role").$type<MembershipRole>().notNull(),
    active: boolean("active").notNull().default(true),
  },
  (table) => [
    unique("memberships_clinic_id_id_key").on(table.clinicId, table.id),
    unique("memberships_clinic_id_user_id_key").on(
      table.clinicId,
      table.userId,
    ),
    index("memberships_user_id_idx").on(table.userId),
    index("memberships_user_discovery_idx")
      .on(table.userId, table.clinicId)
      .where(sql`${table.active} AND ${table.deletedAt} IS NULL`),
    check(
      "memberships_role_ck",
      sql`${table.role} IN ('owner', 'doctor', 'secretary', 'nurse', 'accountant', 'branch_manager')`,
    ),
  ],
)

export const providers = pgTable(
  "providers",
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
    userId: uuid("user_id").notNull(),
    displayName: text("display_name").notNull(),
    specialtyCode: text("specialty_code"),
    licenseNo: text("license_no"),
    photoUrl: text("photo_url"),
    bio: text("bio"),
  },
  (table) => [
    unique("providers_clinic_id_id_key").on(table.clinicId, table.id),
    unique("providers_clinic_id_user_id_key").on(table.clinicId, table.userId),
    foreignKey({
      name: "providers_clinic_id_user_id_fkey",
      columns: [table.clinicId, table.userId],
      foreignColumns: [memberships.clinicId, memberships.userId],
    }),
  ],
)
