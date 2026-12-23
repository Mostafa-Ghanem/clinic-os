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
  uuid,
} from "drizzle-orm/pg-core"
import { clinics } from "./locations.ts"
import { type AppointmentStatus, appointments } from "./scheduling.ts"
import { memberships } from "./staff.ts"

const APPOINTMENT_STATUS_SQL =
  "('booked', 'confirmed', 'arrived', 'in_room', 'done', 'no_show', 'cancelled')"

export const appointmentEvents = pgTable(
  "appointment_events",
  {
    id: uuid("id").primaryKey(),
    clinicId: uuid("clinic_id")
      .notNull()
      .references(() => clinics.id),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" })
      .notNull()
      .defaultNow(),
    appointmentId: uuid("appointment_id").notNull(),
    fromStatus: text("from_status").$type<AppointmentStatus>(),
    toStatus: text("to_status").$type<AppointmentStatus>().notNull(),
    actorId: uuid("actor_id"),
    at: timestamp("at", { withTimezone: true, mode: "string" }).notNull(),
  },
  (table) => [
    unique("appointment_events_clinic_id_id_key").on(table.clinicId, table.id),
    foreignKey({
      name: "appointment_events_clinic_id_appointment_id_fkey",
      columns: [table.clinicId, table.appointmentId],
      foreignColumns: [appointments.clinicId, appointments.id],
    }),
    foreignKey({
      name: "appointment_events_clinic_id_actor_id_fkey",
      columns: [table.clinicId, table.actorId],
      foreignColumns: [memberships.clinicId, memberships.userId],
    }),
    index("appointment_events_clinic_id_actor_id_idx").on(
      table.clinicId,
      table.actorId,
    ),
    index("appointment_events_history_idx").on(
      table.clinicId,
      table.appointmentId,
      table.at,
      table.id,
    ),
    check(
      "appointment_events_from_status_ck",
      sql`${table.fromStatus} IS NULL OR ${table.fromStatus} IN ${sql.raw(APPOINTMENT_STATUS_SQL)}`,
    ),
    check(
      "appointment_events_to_status_ck",
      sql`${table.toStatus} IN ${sql.raw(APPOINTMENT_STATUS_SQL)}`,
    ),
    check(
      "appointment_events_status_transition_ck",
      sql`${table.fromStatus} IS DISTINCT FROM ${table.toStatus}`,
    ),
  ],
)

export const queueEntries = pgTable(
  "queue_entries",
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
    position: integer("position").notNull(),
    calledAt: timestamp("called_at", { withTimezone: true, mode: "string" }),
    enteredAt: timestamp("entered_at", { withTimezone: true, mode: "string" }),
    leftAt: timestamp("left_at", { withTimezone: true, mode: "string" }),
  },
  (table) => [
    unique("queue_entries_clinic_id_id_key").on(table.clinicId, table.id),
    unique("queue_entries_clinic_id_appointment_id_key").on(
      table.clinicId,
      table.appointmentId,
    ),
    foreignKey({
      name: "queue_entries_clinic_id_appointment_id_fkey",
      columns: [table.clinicId, table.appointmentId],
      foreignColumns: [appointments.clinicId, appointments.id],
    }),
    index("queue_entries_active_board_idx")
      .on(table.clinicId, table.position, table.id)
      .where(sql`${table.deletedAt} IS NULL AND ${table.leftAt} IS NULL`),
    check("queue_entries_position_ck", sql`${table.position} >= 1`),
    check(
      "queue_entries_timestamps_ck",
      sql`(${table.enteredAt} IS NULL OR (${table.calledAt} IS NOT NULL AND ${table.enteredAt} >= ${table.calledAt})) AND (${table.leftAt} IS NULL OR (${table.enteredAt} IS NOT NULL AND ${table.leftAt} >= ${table.enteredAt}))`,
    ),
  ],
)
