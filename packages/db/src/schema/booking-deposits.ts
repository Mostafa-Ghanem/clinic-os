import { sql } from "drizzle-orm"
import {
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core"
import { payments } from "./billing.ts"
import { clinics } from "./locations.ts"
import { appointments } from "./scheduling.ts"

export const bookingDeposits = pgTable(
  "booking_deposits",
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
    appointmentId: uuid("appointment_id").notNull(),
    paymentId: uuid("payment_id"),
    provider: text("provider").notNull(),
    providerReference: text("provider_reference"),
    idempotencyKey: text("idempotency_key").notNull(),
    amountPiastres: integer("amount_piastres").notNull(),
    status: text("status")
      .$type<"pending" | "paid" | "failed" | "cancelled">()
      .notNull()
      .default("pending"),
    processedAt: timestamp("processed_at", {
      withTimezone: true,
      mode: "string",
    }),
  },
  (t) => [
    unique("booking_deposits_clinic_id_id_key").on(t.clinicId, t.id),
    unique("booking_deposits_payment_id_key").on(t.paymentId),
    unique("booking_deposits_clinic_id_idempotency_key_key").on(
      t.clinicId,
      t.idempotencyKey,
    ),
    uniqueIndex("booking_deposits_provider_reference_uq")
      .on(t.clinicId, t.provider, t.providerReference)
      .where(sql`${t.providerReference} IS NOT NULL`),
    uniqueIndex("booking_deposits_active_appointment_uq")
      .on(t.clinicId, t.appointmentId)
      .where(sql`${t.deletedAt} IS NULL AND ${t.status} IN ('pending','paid')`),
    index("booking_deposits_appointment_fk_idx").on(
      t.clinicId,
      t.appointmentId,
    ),
    index("booking_deposits_payment_fk_idx").on(t.clinicId, t.paymentId),
    foreignKey({
      name: "booking_deposits_appointment_fkey",
      columns: [t.clinicId, t.appointmentId],
      foreignColumns: [appointments.clinicId, appointments.id],
    }),
    foreignKey({
      name: "booking_deposits_payment_fkey",
      columns: [t.clinicId, t.paymentId],
      foreignColumns: [payments.clinicId, payments.id],
    }),
    check(
      "booking_deposits_provider_ck",
      sql`${t.provider} ~ '^[a-z][a-z0-9_]{1,31}$'`,
    ),
    check("booking_deposits_amount_ck", sql`${t.amountPiastres} > 0`),
    check(
      "booking_deposits_status_ck",
      sql`${t.status} IN ('pending','paid','failed','cancelled')`,
    ),
    check(
      "booking_deposits_paid_ck",
      sql`(${t.status} = 'paid' AND ${t.paymentId} IS NOT NULL AND ${t.processedAt} IS NOT NULL) OR (${t.status} <> 'paid' AND ${t.paymentId} IS NULL)`,
    ),
  ],
)
