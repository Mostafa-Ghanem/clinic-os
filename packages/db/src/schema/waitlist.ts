import { sql } from "drizzle-orm"
import {
  check,
  date,
  foreignKey,
  index,
  pgTable,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core"
import { branches, clinics } from "./locations.ts"
import { patients } from "./patients.ts"
import { appointments } from "./scheduling.ts"
import { services } from "./services.ts"
import { memberships, providers } from "./staff.ts"

export type WaitlistEntryStatus = "waiting" | "offered" | "booked" | "cancelled"
export type WaitlistOfferStatus =
  "pending" | "accepted" | "declined" | "expired" | "unavailable" | "withdrawn"
export type WaitlistSendStatus = "pending" | "sent" | "failed"

const instant = (name: string) =>
  timestamp(name, { withTimezone: true, mode: "string" })

export const waitlistEntries = pgTable(
  "waitlist_entries",
  {
    id: uuid("id").primaryKey(),
    clinicId: uuid("clinic_id")
      .notNull()
      .references(() => clinics.id),
    createdAt: instant("created_at").notNull().defaultNow(),
    updatedAt: instant("updated_at").notNull().defaultNow(),
    patientId: uuid("patient_id").notNull(),
    providerId: uuid("provider_id").notNull(),
    branchId: uuid("branch_id").notNull(),
    serviceId: uuid("service_id").notNull(),
    dateFrom: date("date_from", { mode: "string" }).notNull(),
    dateTo: date("date_to", { mode: "string" }).notNull(),
    status: text("status")
      .$type<WaitlistEntryStatus>()
      .notNull()
      .default("waiting"),
    createdBy: uuid("created_by").notNull(),
  },
  (t) => [
    unique("waitlist_entries_clinic_id_id_key").on(t.clinicId, t.id),
    foreignKey({
      name: "waitlist_entries_patient_fkey",
      columns: [t.clinicId, t.patientId],
      foreignColumns: [patients.clinicId, patients.id],
    }),
    foreignKey({
      name: "waitlist_entries_provider_fkey",
      columns: [t.clinicId, t.providerId],
      foreignColumns: [providers.clinicId, providers.id],
    }),
    foreignKey({
      name: "waitlist_entries_branch_fkey",
      columns: [t.clinicId, t.branchId],
      foreignColumns: [branches.clinicId, branches.id],
    }),
    foreignKey({
      name: "waitlist_entries_service_fkey",
      columns: [t.clinicId, t.serviceId],
      foreignColumns: [services.clinicId, services.id],
    }),
    foreignKey({
      name: "waitlist_entries_created_by_fkey",
      columns: [t.clinicId, t.createdBy],
      foreignColumns: [memberships.clinicId, memberships.userId],
    }),
    uniqueIndex("waitlist_entries_live_uq")
      .on(t.clinicId, t.patientId, t.providerId, t.branchId)
      .where(sql`${t.status} IN ('waiting', 'offered')`),
    index("waitlist_entries_queue_idx")
      .on(t.clinicId, t.providerId, t.branchId, t.createdAt)
      .where(sql`${t.status} = 'waiting'`),
    check("waitlist_entries_range_ck", sql`${t.dateTo} >= ${t.dateFrom}`),
    check(
      "waitlist_entries_status_ck",
      sql`${t.status} IN ('waiting', 'offered', 'booked', 'cancelled')`,
    ),
  ],
)

export const waitlistOffers = pgTable(
  "waitlist_offers",
  {
    id: uuid("id").primaryKey(),
    clinicId: uuid("clinic_id")
      .notNull()
      .references(() => clinics.id),
    createdAt: instant("created_at").notNull().defaultNow(),
    updatedAt: instant("updated_at").notNull().defaultNow(),
    entryId: uuid("entry_id").notNull(),
    providerId: uuid("provider_id").notNull(),
    branchId: uuid("branch_id").notNull(),
    startsAt: instant("starts_at").notNull(),
    expiresAt: instant("expires_at").notNull(),
    status: text("status")
      .$type<WaitlistOfferStatus>()
      .notNull()
      .default("pending"),
    appointmentId: uuid("appointment_id"),
    sendStatus: text("send_status")
      .$type<WaitlistSendStatus>()
      .notNull()
      .default("pending"),
    sendAttempts: smallint("send_attempts").notNull().default(0),
    nextSendAt: instant("next_send_at").notNull(),
    providerMsgId: text("provider_msg_id"),
  },
  (t) => [
    unique("waitlist_offers_clinic_id_id_key").on(t.clinicId, t.id),
    foreignKey({
      name: "waitlist_offers_entry_fkey",
      columns: [t.clinicId, t.entryId],
      foreignColumns: [waitlistEntries.clinicId, waitlistEntries.id],
    }),
    foreignKey({
      name: "waitlist_offers_provider_fkey",
      columns: [t.clinicId, t.providerId],
      foreignColumns: [providers.clinicId, providers.id],
    }),
    foreignKey({
      name: "waitlist_offers_branch_fkey",
      columns: [t.clinicId, t.branchId],
      foreignColumns: [branches.clinicId, branches.id],
    }),
    foreignKey({
      name: "waitlist_offers_appointment_fkey",
      columns: [t.clinicId, t.appointmentId],
      foreignColumns: [appointments.clinicId, appointments.id],
    }),
    uniqueIndex("waitlist_offers_entry_pending_uq")
      .on(t.clinicId, t.entryId)
      .where(sql`${t.status} = 'pending'`),
    uniqueIndex("waitlist_offers_slot_pending_uq")
      .on(t.clinicId, t.providerId, t.startsAt)
      .where(sql`${t.status} = 'pending'`),
    index("waitlist_offers_entry_idx").on(t.clinicId, t.entryId, t.createdAt),
    index("waitlist_offers_due_idx")
      .on(t.clinicId, t.expiresAt)
      .where(sql`${t.status} = 'pending'`),
    check(
      "waitlist_offers_expiry_ck",
      sql`${t.expiresAt} > ${t.createdAt} AND ${t.expiresAt} <= ${t.startsAt}`,
    ),
    check(
      "waitlist_offers_status_ck",
      sql`${t.status} IN ('pending', 'accepted', 'declined', 'expired', 'unavailable', 'withdrawn')`,
    ),
    check(
      "waitlist_offers_accepted_ck",
      sql`(${t.status} = 'accepted') = (${t.appointmentId} IS NOT NULL)`,
    ),
    check(
      "waitlist_offers_send_status_ck",
      sql`${t.sendStatus} IN ('pending', 'sent', 'failed')`,
    ),
  ],
)
