import { sql } from "drizzle-orm"
import {
  check,
  customType,
  integer,
  pgTable,
  smallint,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core"
import { clinics } from "./locations.ts"

export const digest = customType<{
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
    if (Buffer.isBuffer(value)) return value
    if (value instanceof Uint8Array) return Buffer.from(value)
    if (typeof value === "string")
      return Buffer.from(
        value.startsWith("\\x") ? value.slice(2) : value,
        "hex",
      )
    throw new Error("Unsupported bytea driver value")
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
    secretDigest: digest("secret_digest").notNull(),
    expiresAt: timestamp("expires_at", {
      withTimezone: true,
      mode: "string",
    }).notNull(),
    generation: integer("generation").notNull().default(1),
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
  (t) => [
    unique("booking_phone_challenges_clinic_id_id_key").on(t.clinicId, t.id),
    unique("booking_phone_challenges_clinic_id_phone_e164_key").on(
      t.clinicId,
      t.phoneE164,
    ),
    check(
      "booking_phone_challenges_phone_ck",
      sql`${t.phoneE164} ~ '^[+]20(10|11|12|15)[0-9]{8}$'`,
    ),
    check(
      "booking_phone_challenges_digest_ck",
      sql`octet_length(${t.secretDigest}) = 32`,
    ),
    check(
      "booking_phone_challenges_expiry_ck",
      sql`${t.expiresAt} > ${t.createdAt}`,
    ),
    check("booking_phone_challenges_generation_ck", sql`${t.generation} >= 1`),
    check(
      "booking_phone_challenges_attempts_ck",
      sql`${t.attempts} BETWEEN 0 AND 5`,
    ),
    check(
      "booking_phone_challenges_lock_ck",
      sql`${t.lockedUntil} IS NULL OR ${t.attempts} = 5`,
    ),
    check(
      "booking_phone_challenges_consumed_ck",
      sql`${t.consumedAt} IS NULL OR (${t.verifiedAt} IS NOT NULL AND ${t.consumedAt} >= ${t.verifiedAt})`,
    ),
  ],
)
