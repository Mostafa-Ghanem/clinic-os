import { sql } from "drizzle-orm"
import {
  check,
  customType,
  index,
  pgTable,
  smallint,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core"
import { clinics } from "./locations.ts"

const bytea = customType<{
  data: Buffer
  driverData: Buffer | Uint8Array | string
}>({
  dataType: () => "bytea",
  toDriver: (value) => value,
  fromDriver: (value) => {
    if (Buffer.isBuffer(value)) return value
    if (value instanceof Uint8Array) return Buffer.from(value)
    if (typeof value === "string")
      return Buffer.from(
        value.startsWith("\\x") ? value.slice(2) : value,
        "hex",
      )
    throw new Error("Unsupported digest value")
  },
})

export const bookingPhoneChallenges = pgTable(
  "booking_phone_challenges",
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
    phoneE164: text("phone_e164").notNull(),
    secretDigest: bytea("secret_digest").notNull(),
    expiresAt: timestamp("expires_at", {
      withTimezone: true,
      mode: "string",
    }).notNull(),
    generation: smallint("generation").notNull().default(1),
    attempts: smallint("attempts").notNull().default(0),
    lockedUntil: timestamp("locked_until", {
      withTimezone: true,
      mode: "string",
    }),
    verifiedAt: timestamp("verified_at", {
      withTimezone: true,
      mode: "string",
    }),
    consumedAt: timestamp("consumed_at", {
      withTimezone: true,
      mode: "string",
    }),
  },
  (table) => [
    unique("booking_phone_challenges_clinic_id_id_key").on(
      table.clinicId,
      table.id,
    ),
    unique("booking_phone_challenges_clinic_id_phone_e164_key").on(
      table.clinicId,
      table.phoneE164,
    ),
    index("booking_phone_challenges_clinic_id_expires_at_idx").on(
      table.clinicId,
      table.expiresAt,
    ),
    check(
      "booking_phone_challenges_phone_e164_ck",
      sql`${table.phoneE164} ~ '^[+]20(10|11|12|15)[0-9]{8}$'`,
    ),
    check(
      "booking_phone_challenges_secret_digest_ck",
      sql`octet_length(${table.secretDigest}) = 32`,
    ),
    check(
      "booking_phone_challenges_expires_at_ck",
      sql`${table.expiresAt} > ${table.createdAt}`,
    ),
    check(
      "booking_phone_challenges_generation_ck",
      sql`${table.generation} >= 1`,
    ),
    check(
      "booking_phone_challenges_attempts_ck",
      sql`${table.attempts} BETWEEN 0 AND 5`,
    ),
    check(
      "booking_phone_challenges_lock_ck",
      sql`${table.lockedUntil} IS NULL OR ${table.attempts} = 5`,
    ),
    check(
      "booking_phone_challenges_consumption_ck",
      sql`${table.consumedAt} IS NULL OR (${table.verifiedAt} IS NOT NULL AND ${table.verifiedAt} <= ${table.consumedAt})`,
    ),
  ],
)
