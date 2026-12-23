import { sql } from "drizzle-orm"
import {
  check,
  date,
  foreignKey,
  index,
  pgTable,
  smallint,
  text,
  time,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core"
import { branches, clinics, rooms } from "./locations.ts"
import { patients } from "./patients.ts"
import { services } from "./services.ts"
import { providers } from "./staff.ts"

export type ScheduleExceptionKind = "off" | "extra"
export type AppointmentStatus =
  | "booked"
  | "confirmed"
  | "arrived"
  | "in_room"
  | "done"
  | "no_show"
  | "cancelled"
export type AppointmentSource = "phone" | "walk_in" | "online"

export const schedules = pgTable(
  "schedules",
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
    providerId: uuid("provider_id").notNull(),
    branchId: uuid("branch_id").notNull(),
    weekday: smallint("weekday").notNull(),
    startTime: time("start_time").notNull(),
    endTime: time("end_time").notNull(),
    slotMin: smallint("slot_min").notNull(),
  },
  (table) => [
    unique("schedules_clinic_id_id_key").on(table.clinicId, table.id),
    foreignKey({
      name: "schedules_clinic_id_provider_id_fkey",
      columns: [table.clinicId, table.providerId],
      foreignColumns: [providers.clinicId, providers.id],
    }),
    foreignKey({
      name: "schedules_clinic_id_branch_id_fkey",
      columns: [table.clinicId, table.branchId],
      foreignColumns: [branches.clinicId, branches.id],
    }),
    index("schedules_clinic_id_provider_id_idx").on(
      table.clinicId,
      table.providerId,
    ),
    index("schedules_clinic_id_branch_id_idx").on(
      table.clinicId,
      table.branchId,
    ),
    uniqueIndex("schedules_slot_window_uq")
      .on(
        table.clinicId,
        table.providerId,
        table.branchId,
        table.weekday,
        table.startTime,
      )
      .where(sql`${table.deletedAt} IS NULL`),
    check("schedules_weekday_ck", sql`${table.weekday} BETWEEN 1 AND 7`),
    check(
      "schedules_window_ck",
      sql`${table.startTime} < ${table.endTime} AND EXTRACT(SECOND FROM ${table.startTime}) = 0 AND EXTRACT(SECOND FROM ${table.endTime}) = 0`,
    ),
    check(
      "schedules_slot_min_ck",
      sql`${table.slotMin} BETWEEN 5 AND 240 AND ${table.slotMin} % 5 = 0`,
    ),
  ],
)

export const scheduleExceptions = pgTable(
  "schedule_exceptions",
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
    providerId: uuid("provider_id").notNull(),
    branchId: uuid("branch_id").notNull(),
    date: date("date", { mode: "string" }).notNull(),
    kind: text("kind").$type<ScheduleExceptionKind>().notNull(),
    startTime: time("start_time"),
    endTime: time("end_time"),
    reason: text("reason"),
  },
  (table) => [
    unique("schedule_exceptions_clinic_id_id_key").on(table.clinicId, table.id),
    foreignKey({
      name: "schedule_exceptions_clinic_id_provider_id_fkey",
      columns: [table.clinicId, table.providerId],
      foreignColumns: [providers.clinicId, providers.id],
    }),
    foreignKey({
      name: "schedule_exceptions_clinic_id_branch_id_fkey",
      columns: [table.clinicId, table.branchId],
      foreignColumns: [branches.clinicId, branches.id],
    }),
    index("schedule_exceptions_clinic_id_provider_id_idx").on(
      table.clinicId,
      table.providerId,
    ),
    index("schedule_exceptions_clinic_id_branch_id_idx").on(
      table.clinicId,
      table.branchId,
    ),
    uniqueIndex("schedule_exceptions_off_uq")
      .on(table.clinicId, table.providerId, table.branchId, table.date)
      .where(sql`${table.deletedAt} IS NULL AND ${table.kind} = 'off'`),
    uniqueIndex("schedule_exceptions_extra_uq")
      .on(
        table.clinicId,
        table.providerId,
        table.branchId,
        table.date,
        table.startTime,
      )
      .where(sql`${table.deletedAt} IS NULL AND ${table.kind} = 'extra'`),
    check(
      "schedule_exceptions_kind_ck",
      sql`${table.kind} IN ('off', 'extra')`,
    ),
    check(
      "schedule_exceptions_window_ck",
      sql`(${table.kind} = 'off' AND ${table.startTime} IS NULL AND ${table.endTime} IS NULL) OR (${table.kind} = 'extra' AND ${table.startTime} IS NOT NULL AND ${table.endTime} IS NOT NULL AND ${table.startTime} < ${table.endTime} AND EXTRACT(SECOND FROM ${table.startTime}) = 0 AND EXTRACT(SECOND FROM ${table.endTime}) = 0)`,
    ),
  ],
)

export const appointments = pgTable(
  "appointments",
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
    patientId: uuid("patient_id").notNull(),
    providerId: uuid("provider_id").notNull(),
    serviceId: uuid("service_id").notNull(),
    branchId: uuid("branch_id").notNull(),
    roomId: uuid("room_id"),
    startsAt: timestamp("starts_at", {
      withTimezone: true,
      mode: "string",
    }).notNull(),
    endsAt: timestamp("ends_at", {
      withTimezone: true,
      mode: "string",
    }).notNull(),
    status: text("status").$type<AppointmentStatus>().notNull(),
    source: text("source").$type<AppointmentSource>().notNull(),
    bookingCode: text("booking_code").notNull(),
    notes: text("notes"),
  },
  (table) => [
    unique("appointments_clinic_id_id_key").on(table.clinicId, table.id),
    unique("appointments_clinic_id_booking_code_key").on(
      table.clinicId,
      table.bookingCode,
    ),
    unique("appointments_clinic_id_patient_id_id_key").on(
      table.clinicId,
      table.patientId,
      table.id,
    ),
    foreignKey({
      name: "appointments_clinic_id_patient_id_fkey",
      columns: [table.clinicId, table.patientId],
      foreignColumns: [patients.clinicId, patients.id],
    }),
    foreignKey({
      name: "appointments_clinic_id_provider_id_fkey",
      columns: [table.clinicId, table.providerId],
      foreignColumns: [providers.clinicId, providers.id],
    }),
    foreignKey({
      name: "appointments_clinic_id_service_id_fkey",
      columns: [table.clinicId, table.serviceId],
      foreignColumns: [services.clinicId, services.id],
    }),
    foreignKey({
      name: "appointments_clinic_id_branch_id_fkey",
      columns: [table.clinicId, table.branchId],
      foreignColumns: [branches.clinicId, branches.id],
    }),
    foreignKey({
      name: "appointments_clinic_id_branch_id_room_id_fkey",
      columns: [table.clinicId, table.branchId, table.roomId],
      foreignColumns: [rooms.clinicId, rooms.branchId, rooms.id],
    }),
    index("appointments_clinic_id_provider_id_idx").on(
      table.clinicId,
      table.providerId,
    ),
    index("appointments_clinic_id_service_id_idx").on(
      table.clinicId,
      table.serviceId,
    ),
    index("appointments_clinic_id_branch_id_room_id_idx").on(
      table.clinicId,
      table.branchId,
      table.roomId,
    ),
    index("appointments_branch_schedule_idx")
      .on(table.clinicId, table.branchId, table.startsAt, table.id)
      .where(sql`${table.deletedAt} IS NULL`),
    index("appointments_patient_history_idx")
      .on(table.clinicId, table.patientId, sql`${table.startsAt} DESC`)
      .where(sql`${table.deletedAt} IS NULL`),
    check(
      "appointments_time_bounds_ck",
      sql`${table.endsAt} > ${table.startsAt}`,
    ),
    check(
      "appointments_status_ck",
      sql`${table.status} IN ('booked', 'confirmed', 'arrived', 'in_room', 'done', 'no_show', 'cancelled')`,
    ),
    check(
      "appointments_source_ck",
      sql`${table.source} IN ('phone', 'walk_in', 'online')`,
    ),
    check(
      "appointments_booking_code_ck",
      sql`${table.bookingCode} ~ '^[A-Z0-9]{12}$'`,
    ),
  ],
)
