import { branches, rooms } from "@clinic-os/db/schema/locations"
import { patients } from "@clinic-os/db/schema/patients"
import {
  appointments,
  scheduleExceptions,
  schedules,
} from "@clinic-os/db/schema/scheduling"
import { serviceProviders, services } from "@clinic-os/db/schema/services"
import { memberships, providers } from "@clinic-os/db/schema/staff"
import {
  type Appointment,
  type AppointmentBookingOptions,
  type AppointmentCalendarQuery,
  type AppointmentList,
  type AppointmentSource,
  type AppointmentStatus,
  appointmentSourceSchema,
  appointmentStatusSchema,
  type PatientVisits,
} from "@clinic-os/shared/appointments"
import type { CalendarDate, Id, Instant } from "@clinic-os/shared/base"
import {
  type BusyInterval,
  cairoDayBounds,
  type ScheduleException,
  type WeeklyWindow,
} from "@clinic-os/shared/free-slots"
import {
  and,
  asc,
  eq,
  gt,
  gte,
  inArray,
  isNull,
  lt,
  ne,
  or,
  sql,
} from "drizzle-orm"
import { z } from "zod"
import { AppError } from "../../lib/http.ts"
import type { TenantContext } from "../../lib/tenancy.ts"

export type AppointmentWriteScope = Pick<TenantContext, "clinicId" | "orm">

const dayListRowSchema = z.object({
  total: z.coerce.number().int().min(0),
  id: z.string().nullable(),
  patient_id: z.string().nullable(),
  patient_name: z.string().nullable(),
  provider_id: z.string().nullable(),
  branch_id: z.string().nullable(),
  service_id: z.string().nullable(),
  room_id: z.string().nullable(),
  starts_at: z.string().nullable(),
  ends_at: z.string().nullable(),
  status: appointmentStatusSchema.nullable(),
  source: appointmentSourceSchema.nullable(),
  booking_code: z.string().nullable(),
  notes: z.string().nullable(),
  created_at: z.string().nullable(),
  updated_at: z.string().nullable(),
})

function requiredDayValue<T>(value: T | null): T {
  if (value === null) throw new Error("appointment page row is incomplete")
  return value
}

const BLOCKING_STATUSES: readonly AppointmentStatus[] = [
  "booked",
  "confirmed",
  "arrived",
  "in_room",
]

const ELIGIBLE_PROVIDER_ROLES = ["owner", "doctor"] as const

export interface SlotInputsQuery {
  readonly date: CalendarDate
  readonly branchId: Id
  readonly providerId: Id
  readonly serviceId: Id
  readonly roomId?: Id | null | undefined
  readonly excludeAppointmentId?: Id | undefined
}

export interface SlotInputsOptions {
  readonly lockProvider?: boolean | undefined
  readonly providerPath?: "body.providerId" | "query.providerId" | undefined
}

export interface SlotInputs {
  readonly date: CalendarDate
  readonly durationMin: number
  readonly weekly: readonly WeeklyWindow[]
  readonly exceptions: readonly ScheduleException[]
  readonly busy: readonly BusyInterval[]
}

export interface InsertAppointmentInput {
  readonly id: Id
  readonly patientId: Id
  readonly providerId: Id
  readonly branchId: Id
  readonly serviceId: Id
  readonly roomId: Id | null
  readonly startsAt: Instant
  readonly endsAt: Instant
  readonly status: AppointmentStatus
  readonly source: AppointmentSource
  readonly bookingCode: string
  readonly notes: string | null
  readonly createdAt: Instant
  readonly updatedAt: Instant
}

function toUtcInstant(value: string): Instant {
  const normalized = value.replace(" ", "T").replace(/([+-][0-9]{2})$/, "$1:00")
  const parsed = new Date(normalized)
  if (Number.isNaN(parsed.getTime())) {
    throw new Error("Invalid database timestamp")
  }
  return parsed.toISOString()
}

function toHourMinute(value: string): string {
  return value.slice(0, 5)
}

function mapAppointmentRow(row: {
  readonly id: Id
  readonly patientId: Id
  readonly patientName: string
  readonly providerId: Id
  readonly branchId: Id
  readonly serviceId: Id
  readonly roomId: Id | null
  readonly startsAt: string
  readonly endsAt: string
  readonly status: AppointmentStatus
  readonly source: AppointmentSource
  readonly bookingCode: string
  readonly notes: string | null
  readonly createdAt: string
  readonly updatedAt: string
}): Appointment {
  return {
    id: row.id,
    patientId: row.patientId,
    patientName: row.patientName,
    providerId: row.providerId,
    branchId: row.branchId,
    serviceId: row.serviceId,
    roomId: row.roomId ?? null,
    startsAt: toUtcInstant(row.startsAt),
    endsAt: toUtcInstant(row.endsAt),
    status: row.status,
    source: row.source,
    bookingCode: row.bookingCode,
    notes: row.notes ?? null,
    createdAt: toUtcInstant(row.createdAt),
    updatedAt: toUtcInstant(row.updatedAt),
  }
}

export async function listDay(
  scope: TenantContext,
  query: AppointmentCalendarQuery,
): Promise<AppointmentList> {
  const day = cairoDayBounds(query.date)
  const conditions = [
    eq(appointments.clinicId, scope.clinicId),
    isNull(appointments.deletedAt),
    gte(appointments.startsAt, day.startsAt),
    lt(appointments.startsAt, day.endsAt),
  ]
  if (query.branchId !== undefined) {
    conditions.push(eq(appointments.branchId, query.branchId))
  }
  if (query.providerId !== undefined) {
    conditions.push(eq(appointments.providerId, query.providerId))
  }

  const whereClause = and(...conditions)
  const rawRows = await scope.orm.execute(sql`
    WITH matching AS MATERIALIZED (
      SELECT appointments.*, patients.full_name AS patient_name
      FROM public.appointments
      INNER JOIN public.patients
        ON patients.clinic_id = appointments.clinic_id AND patients.id = appointments.patient_id AND patients.deleted_at IS NULL
      WHERE ${whereClause}
    ), total_count AS (
      SELECT COUNT(*)::int AS total FROM matching
    ), page_rows AS (
      SELECT * FROM matching ORDER BY starts_at, id
      LIMIT ${query.pageSize} OFFSET ${(query.page - 1) * query.pageSize}
    )
    SELECT tc.total, pr.* FROM total_count AS tc
    LEFT JOIN page_rows AS pr ON TRUE
    ORDER BY pr.starts_at NULLS LAST, pr.id NULLS LAST
  `)
  const rows = z.array(dayListRowSchema).parse(rawRows)

  return {
    data: rows
      .filter((row) => row.id !== null)
      .map((row) =>
        mapAppointmentRow({
          id: requiredDayValue(row.id),
          patientId: requiredDayValue(row.patient_id),
          patientName: requiredDayValue(row.patient_name),
          providerId: requiredDayValue(row.provider_id),
          branchId: requiredDayValue(row.branch_id),
          serviceId: requiredDayValue(row.service_id),
          roomId: row.room_id,
          startsAt: requiredDayValue(row.starts_at),
          endsAt: requiredDayValue(row.ends_at),
          status: requiredDayValue(row.status),
          source: requiredDayValue(row.source),
          bookingCode: requiredDayValue(row.booking_code),
          notes: row.notes,
          createdAt: requiredDayValue(row.created_at),
          updatedAt: requiredDayValue(row.updated_at),
        }),
      ),
    page: query.page,
    pageSize: query.pageSize,
    total: rows[0]?.total ?? 0,
  }
}

// Appointments with their patient's name, for one clinic.
function selectAppointments(scope: TenantContext) {
  return scope.orm
    .select({
      id: appointments.id,
      patientId: appointments.patientId,
      patientName: patients.fullName,
      providerId: appointments.providerId,
      branchId: appointments.branchId,
      serviceId: appointments.serviceId,
      roomId: appointments.roomId,
      startsAt: appointments.startsAt,
      endsAt: appointments.endsAt,
      status: appointments.status,
      source: appointments.source,
      bookingCode: appointments.bookingCode,
      notes: appointments.notes,
      createdAt: appointments.createdAt,
      updatedAt: appointments.updatedAt,
    })
    .from(appointments)
    .innerJoin(
      patients,
      and(
        eq(patients.clinicId, appointments.clinicId),
        eq(patients.id, appointments.patientId),
        isNull(patients.deletedAt),
      ),
    )
}

export async function getAppointment(
  scope: TenantContext,
  id: Id,
): Promise<Appointment | undefined> {
  const [row] = await selectAppointments(scope)
    .where(
      and(
        eq(appointments.clinicId, scope.clinicId),
        eq(appointments.id, id),
        isNull(appointments.deletedAt),
      ),
    )
    .limit(1)

  return row === undefined ? undefined : mapAppointmentRow(row)
}

// One patient's visits starting inside the window, plus the id of every visit
// of theirs that was cancelled or missed, whenever it was.
export async function patientVisits(
  scope: TenantContext,
  patientId: Id,
  window: { readonly startsAt: Instant; readonly endsAt: Instant },
): Promise<PatientVisits> {
  const theirs = [
    eq(appointments.clinicId, scope.clinicId),
    eq(appointments.patientId, patientId),
    isNull(appointments.deletedAt),
  ]
  const coming = await selectAppointments(scope)
    .where(
      and(
        ...theirs,
        gte(appointments.startsAt, window.startsAt),
        lt(appointments.startsAt, window.endsAt),
      ),
    )
    .orderBy(asc(appointments.startsAt), asc(appointments.id))
  const closed = await scope.orm
    .select({ id: appointments.id })
    .from(appointments)
    .where(
      and(...theirs, inArray(appointments.status, ["cancelled", "no_show"])),
    )
  return {
    coming: coming.map(mapAppointmentRow),
    closedIds: closed.map((row) => row.id),
  }
}

export async function bookingOptions(
  scope: TenantContext,
): Promise<AppointmentBookingOptions["data"]> {
  const branchRows = await scope.orm
    .select({
      id: branches.id,
      name: branches.name,
    })
    .from(branches)
    .where(
      and(eq(branches.clinicId, scope.clinicId), isNull(branches.deletedAt)),
    )
    .orderBy(asc(branches.id))

  const providerRows = await scope.orm
    .select({
      id: providers.id,
      name: providers.displayName,
      userId: providers.userId,
    })
    .from(providers)
    .innerJoin(
      memberships,
      and(
        eq(memberships.clinicId, providers.clinicId),
        eq(memberships.userId, providers.userId),
        isNull(memberships.deletedAt),
        eq(memberships.active, true),
        inArray(memberships.role, ELIGIBLE_PROVIDER_ROLES),
      ),
    )
    .where(
      and(eq(providers.clinicId, scope.clinicId), isNull(providers.deletedAt)),
    )
    .orderBy(asc(providers.id))

  const serviceRows = await scope.orm
    .select({
      id: services.id,
      nameAr: services.nameAr,
      nameEn: services.nameEn,
      durationMin: services.durationMin,
    })
    .from(services)
    .where(
      and(eq(services.clinicId, scope.clinicId), isNull(services.deletedAt)),
    )
    .orderBy(asc(services.id))

  const roomRows = await scope.orm
    .select({
      id: rooms.id,
      branchId: rooms.branchId,
      name: rooms.name,
    })
    .from(rooms)
    .innerJoin(
      branches,
      and(
        eq(branches.clinicId, rooms.clinicId),
        eq(branches.id, rooms.branchId),
        isNull(branches.deletedAt),
      ),
    )
    .where(and(eq(rooms.clinicId, scope.clinicId), isNull(rooms.deletedAt)))
    .orderBy(asc(rooms.id))

  return {
    branches: branchRows,
    providers: providerRows.map((row) => ({
      id: row.id,
      name: row.name,
      isSelf: row.userId === scope.userId,
    })),
    services: serviceRows.map((row) => ({
      id: row.id,
      nameAr: row.nameAr,
      nameEn: row.nameEn ?? null,
      durationMin: row.durationMin,
    })),
    rooms: roomRows,
  }
}

async function verifyEligibleProvider(
  scope: AppointmentWriteScope,
  providerId: Id,
  lockProvider: boolean,
): Promise<void> {
  const baseQuery = scope.orm
    .select({ id: providers.id })
    .from(providers)
    .innerJoin(
      memberships,
      and(
        eq(memberships.clinicId, providers.clinicId),
        eq(memberships.userId, providers.userId),
        isNull(memberships.deletedAt),
        eq(memberships.active, true),
        inArray(memberships.role, ELIGIBLE_PROVIDER_ROLES),
      ),
    )
    .where(
      and(
        eq(providers.clinicId, scope.clinicId),
        eq(providers.id, providerId),
        isNull(providers.deletedAt),
      ),
    )
    .limit(1)

  const [provider] = lockProvider
    ? await baseQuery.for("no key update", { of: providers })
    : await baseQuery

  if (provider === undefined) {
    throw new AppError("NOT_FOUND")
  }
}

export async function slotInputs(
  scope: AppointmentWriteScope,
  input: SlotInputsQuery,
  options?: SlotInputsOptions,
): Promise<SlotInputs> {
  const lockProvider = options?.lockProvider ?? true
  await verifyEligibleProvider(scope, input.providerId, lockProvider)

  const [branch] = await scope.orm
    .select({ id: branches.id })
    .from(branches)
    .where(
      and(
        eq(branches.clinicId, scope.clinicId),
        eq(branches.id, input.branchId),
        isNull(branches.deletedAt),
      ),
    )
    .limit(1)
  if (branch === undefined) {
    throw new AppError("NOT_FOUND")
  }

  const [service] = await scope.orm
    .select({ id: services.id, durationMin: services.durationMin })
    .from(services)
    .where(
      and(
        eq(services.clinicId, scope.clinicId),
        eq(services.id, input.serviceId),
        isNull(services.deletedAt),
      ),
    )
    .limit(1)
  if (service === undefined) {
    throw new AppError("NOT_FOUND")
  }

  if (input.roomId !== undefined && input.roomId !== null) {
    const [room] = await scope.orm
      .select({ id: rooms.id })
      .from(rooms)
      .where(
        and(
          eq(rooms.clinicId, scope.clinicId),
          eq(rooms.id, input.roomId),
          eq(rooms.branchId, input.branchId),
          isNull(rooms.deletedAt),
        ),
      )
      .limit(1)
    if (room === undefined) {
      throw new AppError("NOT_FOUND")
    }
  }

  const assignments = await scope.orm
    .select({ providerId: serviceProviders.providerId })
    .from(serviceProviders)
    .where(
      and(
        eq(serviceProviders.clinicId, scope.clinicId),
        eq(serviceProviders.serviceId, input.serviceId),
        isNull(serviceProviders.deletedAt),
      ),
    )
  if (
    assignments.length > 0 &&
    !assignments.some((row) => row.providerId === input.providerId)
  ) {
    throw new AppError("VALIDATION_ERROR", [
      {
        path: options?.providerPath ?? "body.providerId",
        code: "provider_unavailable",
      },
    ])
  }

  const weeklyRows = await scope.orm
    .select({
      weekday: schedules.weekday,
      startTime: schedules.startTime,
      endTime: schedules.endTime,
      slotMin: schedules.slotMin,
    })
    .from(schedules)
    .where(
      and(
        eq(schedules.clinicId, scope.clinicId),
        eq(schedules.providerId, input.providerId),
        eq(schedules.branchId, input.branchId),
        isNull(schedules.deletedAt),
      ),
    )

  const exceptionRows = await scope.orm
    .select({
      kind: scheduleExceptions.kind,
      startTime: scheduleExceptions.startTime,
      endTime: scheduleExceptions.endTime,
    })
    .from(scheduleExceptions)
    .where(
      and(
        eq(scheduleExceptions.clinicId, scope.clinicId),
        eq(scheduleExceptions.providerId, input.providerId),
        eq(scheduleExceptions.branchId, input.branchId),
        eq(scheduleExceptions.date, input.date),
        isNull(scheduleExceptions.deletedAt),
      ),
    )

  const day = cairoDayBounds(input.date)
  const roomId = input.roomId ?? null
  const resourceFilter =
    roomId !== null
      ? or(
          eq(appointments.providerId, input.providerId),
          eq(appointments.roomId, roomId),
        )
      : eq(appointments.providerId, input.providerId)

  const busyConditions = [
    eq(appointments.clinicId, scope.clinicId),
    isNull(appointments.deletedAt),
    inArray(appointments.status, BLOCKING_STATUSES),
    lt(appointments.startsAt, day.endsAt),
    gt(appointments.endsAt, day.startsAt),
    resourceFilter,
  ]
  if (input.excludeAppointmentId !== undefined) {
    busyConditions.push(ne(appointments.id, input.excludeAppointmentId))
  }

  const busyRows = await scope.orm
    .select({
      startsAt: appointments.startsAt,
      endsAt: appointments.endsAt,
    })
    .from(appointments)
    .where(and(...busyConditions))

  return {
    date: input.date,
    durationMin: service.durationMin,
    weekly: weeklyRows.map((row) => ({
      weekday: row.weekday,
      startTime: toHourMinute(row.startTime),
      endTime: toHourMinute(row.endTime),
      slotMin: row.slotMin,
    })),
    exceptions: exceptionRows.map((row): ScheduleException => {
      if (row.kind === "off") {
        return { kind: "off" }
      }
      if (row.startTime === null || row.endTime === null) {
        throw new Error("Invalid extra schedule exception window")
      }
      return {
        kind: "extra",
        startTime: toHourMinute(row.startTime),
        endTime: toHourMinute(row.endTime),
      }
    }),
    busy: busyRows.map((row) => ({
      startsAt: toUtcInstant(row.startsAt),
      endsAt: toUtcInstant(row.endsAt),
    })),
  }
}

export async function insertAppointment(
  scope: AppointmentWriteScope,
  input: InsertAppointmentInput,
): Promise<Appointment> {
  const [patient] = await scope.orm
    .select({ id: patients.id, fullName: patients.fullName })
    .from(patients)
    .where(
      and(
        eq(patients.clinicId, scope.clinicId),
        eq(patients.id, input.patientId),
        isNull(patients.deletedAt),
      ),
    )
    .limit(1)
  if (patient === undefined) {
    throw new AppError("NOT_FOUND")
  }

  const [row] = await scope.orm
    .insert(appointments)
    .values({
      id: input.id,
      clinicId: scope.clinicId,
      patientId: input.patientId,
      providerId: input.providerId,
      branchId: input.branchId,
      serviceId: input.serviceId,
      roomId: input.roomId,
      startsAt: input.startsAt,
      endsAt: input.endsAt,
      status: input.status,
      source: input.source,
      bookingCode: input.bookingCode,
      notes: input.notes,
      createdAt: input.createdAt,
      updatedAt: input.updatedAt,
    })
    .returning()

  if (row === undefined) {
    throw new Error("Failed to insert appointment")
  }

  return mapAppointmentRow({
    ...row,
    patientName: patient.fullName,
  })
}
