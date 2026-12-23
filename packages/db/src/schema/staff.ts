import { sql } from "drizzle-orm"
import {
  boolean,
  check,
  customType,
  foreignKey,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core"
import { clinics } from "./locations.ts"

const bytea = customType<{
  data: Buffer
  driverData: Buffer | Uint8Array | string
}>({
  dataType() {
    return "bytea"
  },
  toDriver(value) {
    return value
  },
  fromDriver(value) {
    if (Buffer.isBuffer(value)) {
      return value
    }
    if (value instanceof Uint8Array) {
      return Buffer.from(value)
    }
    if (typeof value === "string") {
      return value.startsWith("\\x")
        ? Buffer.from(value.slice(2), "hex")
        : Buffer.from(value, "hex")
    }
    throw new Error("Unsupported bytea driver value")
  },
})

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
    managedClinicId: uuid("managed_clinic_id").references(() => clinics.id),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("users_email_key").on(table.email),
    index("users_managed_clinic_id_idx")
      .on(table.managedClinicId)
      .where(sql`${table.managedClinicId} IS NOT NULL`),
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

export const staffPasswordResets = pgTable(
  "staff_password_resets",
  {
    id: uuid("id").primaryKey(),
    clinicId: uuid("clinic_id").notNull(),
    userId: uuid("user_id").notNull(),
    issuedBy: uuid("issued_by").notNull(),
    tokenDigest: bytea("token_digest").notNull(),
    createdAt: timestamp("created_at", {
      withTimezone: true,
      mode: "string",
    }).notNull(),
    expiresAt: timestamp("expires_at", {
      withTimezone: true,
      mode: "string",
    }).notNull(),
    consumedAt: timestamp("consumed_at", {
      withTimezone: true,
      mode: "string",
    }),
    revokedAt: timestamp("revoked_at", { withTimezone: true, mode: "string" }),
  },
  (table) => [
    unique("staff_password_resets_token_digest_key").on(table.tokenDigest),
    uniqueIndex("staff_password_resets_active_user_uq")
      .on(table.userId)
      .where(sql`${table.consumedAt} IS NULL AND ${table.revokedAt} IS NULL`),
    foreignKey({
      name: "staff_password_resets_clinic_id_user_id_fkey",
      columns: [table.clinicId, table.userId],
      foreignColumns: [memberships.clinicId, memberships.userId],
    }),
    foreignKey({
      name: "staff_password_resets_clinic_id_issued_by_fkey",
      columns: [table.clinicId, table.issuedBy],
      foreignColumns: [memberships.clinicId, memberships.userId],
    }),
    index("staff_password_resets_clinic_id_user_id_idx").on(
      table.clinicId,
      table.userId,
    ),
    index("staff_password_resets_clinic_id_issued_by_idx").on(
      table.clinicId,
      table.issuedBy,
    ),
    check(
      "staff_password_resets_token_digest_ck",
      sql`octet_length(${table.tokenDigest}) = 32`,
    ),
    check(
      "staff_password_resets_expires_at_ck",
      sql`${table.expiresAt} > ${table.createdAt}`,
    ),
    check(
      "staff_password_resets_consumed_revoked_ck",
      sql`(${table.consumedAt} IS NULL OR ${table.revokedAt} IS NULL) AND (${table.consumedAt} IS NULL OR ${table.consumedAt} >= ${table.createdAt}) AND (${table.revokedAt} IS NULL OR ${table.revokedAt} >= ${table.createdAt})`,
    ),
  ],
)

export type SignInLimitScope = "client" | "pair"

export const signInLimits = pgTable(
  "sign_in_limits",
  {
    scope: text("scope").$type<SignInLimitScope>().notNull(),
    subjectDigest: bytea("subject_digest").notNull(),
    windowStart: timestamp("window_start", {
      withTimezone: true,
      mode: "string",
    }).notNull(),
    attempts: integer("attempts").notNull(),
    expiresAt: timestamp("expires_at", {
      withTimezone: true,
      mode: "string",
    }).notNull(),
  },
  (table) => [
    primaryKey({
      name: "sign_in_limits_pkey",
      columns: [table.scope, table.subjectDigest],
    }),
    index("sign_in_limits_expires_at_idx").on(table.expiresAt),
    check("sign_in_limits_scope_ck", sql`${table.scope} IN ('client', 'pair')`),
    check(
      "sign_in_limits_subject_digest_ck",
      sql`octet_length(${table.subjectDigest}) = 32`,
    ),
    check("sign_in_limits_attempts_ck", sql`${table.attempts} >= 0`),
    check(
      "sign_in_limits_expires_at_ck",
      sql`${table.expiresAt} > ${table.windowStart}`,
    ),
  ],
)
