import { auditLog } from "@clinic-os/db/schema/audit"
import { branches } from "@clinic-os/db/schema/locations"
import {
  appointments,
  scheduleExceptions,
  schedules,
} from "@clinic-os/db/schema/scheduling"
import { memberships, providers } from "@clinic-os/db/schema/staff"
import type { Id, Instant } from "@clinic-os/shared/base"
import {
  and,
  asc,
  count,
  eq,
  inArray,
  isNull,
  type SQL,
  sql,
} from "drizzle-orm"
import type { TenantContext } from "../../lib/tenancy.ts"

export type ExceptionKind = "off" | "extra"

export interface ScheduleRow {
  readonly id: Id
  readonly providerId: Id
  readonly branchId: Id
  readonly weekday: number
  readonly startTime: string
  readonly endTime: string
  readonly slotMin: number
  readonly updatedAt: Instant
}

export interface ExceptionRow {
  readonly id: Id
  readonly providerId: Id
  readonly branchId: Id
  readonly date: string
  readonly kind: ExceptionKind
  readonly startTime: string | null
  readonly endTime: string | null
  readonly reason: string | null
  readonly updatedAt: Instant
}

export interface ScheduleFilter {
  readonly providerId?: Id
  readonly branchId?: Id
}

export interface ExceptionFilter extends ScheduleFilter {
  readonly date?: string
}

export interface AuditWrite {
  readonly id: Id
  readonly entity: "schedule" | "schedule_exception"
  readonly entityId: Id
  readonly action: "create" | "update" | "delete"
  readonly fields: readonly string[]
  readonly createdAt: Instant
}

// Postgres returns timestamptz as "YYYY-MM-DD HH:MM:SS.ffffff+00".
export function toUtcInstant(value: string): Instant {
  const normalized = value.replace(" ", "T").replace(/([+-][0-9]{2})$/, "$1:00")
  const parsed = new Date(normalized)
  if (Number.isNaN(parsed.getTime())) {
    throw new Error("Invalid database timestamp")
  }
  return parsed.toISOString()
}

// Postgres returns time as "HH:MM:SS". The API uses "HH:MM" (24:00 allowed).
function hourMinute(value: string): string {
  return value.slice(0, 5)
}

function hourMinuteOrNull(value: string | null): string | null {
  return value === null ? null : hourMinute(value)
}

const scheduleColumns = {
  id: schedules.id,
  providerId: schedules.providerId,
  branchId: schedules.branchId,
  weekday: schedules.weekday,
  startTime: schedules.startTime,
  endTime: schedules.endTime,
  slotMin: schedules.slotMin,
  updatedAt: schedules.updatedAt,
}

const exceptionColumns = {
  id: scheduleExceptions.id,
  providerId: scheduleExceptions.providerId,
  branchId: scheduleExceptions.branchId,
  date: scheduleExceptions.date,
  kind: scheduleExceptions.kind,
  startTime: scheduleExceptions.startTime,
  endTime: scheduleExceptions.endTime,
  reason: scheduleExceptions.reason,
  updatedAt: scheduleExceptions.updatedAt,
}

type RawSchedule = {
  id: Id
  providerId: Id
  branchId: Id
  weekday: number
  startTime: string
  endTime: string
  slotMin: number
  updatedAt: string
}

type RawException = {
  id: Id
  providerId: Id
  branchId: Id
  date: string
  kind: ExceptionKind
  startTime: string | null
  endTime: string | null
  reason: string | null
  updatedAt: string
}

function scheduleRow(raw: RawSchedule): ScheduleRow {
  return {
    ...raw,
    startTime: hourMinute(raw.startTime),
    endTime: hourMinute(raw.endTime),
    updatedAt: toUtcInstant(raw.updatedAt),
  }
}

function exceptionRow(raw: RawException): ExceptionRow {
  return {
    ...raw,
    startTime: hourMinuteOrNull(raw.startTime),
    endTime: hourMinuteOrNull(raw.endTime),
    updatedAt: toUtcInstant(raw.updatedAt),
  }
}

// Takes the active provider row lock. Every writer calls this first, so
// overlap checks and writes for one provider run in serial order.
export async function lockActiveProvider(
  scope: TenantContext,
  providerId: Id,
): Promise<boolean> {
  const [row] = await scope.orm
    .select({ id: providers.id })
    .from(providers)
    .innerJoin(
      memberships,
      and(
        eq(memberships.clinicId, providers.clinicId),
        eq(memberships.userId, providers.userId),
      ),
    )
    .where(
      and(
        eq(providers.clinicId, scope.clinicId),
        eq(providers.id, providerId),
        isNull(providers.deletedAt),
        eq(memberships.active, true),
        isNull(memberships.deletedAt),
      ),
    )
    .limit(1)
    .for("no key update")
  return row !== undefined
}

export async function branchIsActive(
  scope: TenantContext,
  branchId: Id,
): Promise<boolean> {
  const [row] = await scope.orm
    .select({ id: branches.id })
    .from(branches)
    .where(
      and(
        eq(branches.clinicId, scope.clinicId),
        eq(branches.id, branchId),
        isNull(branches.deletedAt),
      ),
    )
    .limit(1)
  return row !== undefined
}

function pageOf(
  page: number,
  pageSize: number,
): { limit: number; offset: number } {
  return { limit: pageSize, offset: (page - 1) * pageSize }
}

export async function countSchedules(
  scope: TenantContext,
  filter: ScheduleFilter,
): Promise<number> {
  const conditions: SQL[] = [
    eq(schedules.clinicId, scope.clinicId),
    isNull(schedules.deletedAt),
  ]
  if (filter.providerId !== undefined) {
    conditions.push(eq(schedules.providerId, filter.providerId))
  }
  if (filter.branchId !== undefined) {
    conditions.push(eq(schedules.branchId, filter.branchId))
  }
  const [row] = await scope.orm
    .select({ total: count() })
    .from(schedules)
    .where(and(...conditions))
  return Number(row?.total ?? 0)
}

export async function listSchedules(
  scope: TenantContext,
  filter: ScheduleFilter,
  page: { page: number; pageSize: number },
): Promise<ScheduleRow[]> {
  const conditions: SQL[] = [
    eq(schedules.clinicId, scope.clinicId),
    isNull(schedules.deletedAt),
  ]
  if (filter.providerId !== undefined) {
    conditions.push(eq(schedules.providerId, filter.providerId))
  }
  if (filter.branchId !== undefined) {
    conditions.push(eq(schedules.branchId, filter.branchId))
  }
  const { limit, offset } = pageOf(page.page, page.pageSize)
  const rows = await scope.orm
    .select(scheduleColumns)
    .from(schedules)
    .where(and(...conditions))
    .orderBy(asc(schedules.id))
    .limit(limit)
    .offset(offset)
  return rows.map(scheduleRow)
}

export async function findSchedule(
  scope: TenantContext,
  id: Id,
): Promise<ScheduleRow | undefined> {
  const [row] = await scope.orm
    .select(scheduleColumns)
    .from(schedules)
    .where(
      and(
        eq(schedules.clinicId, scope.clinicId),
        eq(schedules.id, id),
        isNull(schedules.deletedAt),
      ),
    )
    .limit(1)
  return row === undefined ? undefined : scheduleRow(row)
}

// Weekly rows of one provider on one weekday, in any branch.
export async function weeklyRowsFor(
  scope: TenantContext,
  providerId: Id,
  weekday: number,
): Promise<ScheduleRow[]> {
  const rows = await scope.orm
    .select(scheduleColumns)
    .from(schedules)
    .where(
      and(
        eq(schedules.clinicId, scope.clinicId),
        eq(schedules.providerId, providerId),
        eq(schedules.weekday, weekday),
        isNull(schedules.deletedAt),
      ),
    )
  return rows.map(scheduleRow)
}

export async function insertSchedule(
  scope: TenantContext,
  row: {
    id: Id
    providerId: Id
    branchId: Id
    weekday: number
    startTime: string
    endTime: string
    slotMin: number
    now: Instant
  },
): Promise<ScheduleRow> {
  const [inserted] = await scope.orm
    .insert(schedules)
    .values({
      id: row.id,
      clinicId: scope.clinicId,
      providerId: row.providerId,
      branchId: row.branchId,
      weekday: row.weekday,
      startTime: row.startTime,
      endTime: row.endTime,
      slotMin: row.slotMin,
      createdAt: row.now,
      updatedAt: row.now,
    })
    .returning(scheduleColumns)
  if (inserted === undefined) throw new Error("Failed to insert schedule")
  return scheduleRow(inserted)
}

export async function updateSchedule(
  scope: TenantContext,
  id: Id,
  changes: {
    weekday: number
    startTime: string
    endTime: string
    slotMin: number
    updatedAt: Instant
  },
): Promise<ScheduleRow | undefined> {
  const [row] = await scope.orm
    .update(schedules)
    .set(changes)
    .where(
      and(
        eq(schedules.clinicId, scope.clinicId),
        eq(schedules.id, id),
        isNull(schedules.deletedAt),
      ),
    )
    .returning(scheduleColumns)
  return row === undefined ? undefined : scheduleRow(row)
}

export async function softDeleteSchedule(
  scope: TenantContext,
  id: Id,
  now: Instant,
): Promise<boolean> {
  const rows = await scope.orm
    .update(schedules)
    .set({ deletedAt: now, updatedAt: now })
    .where(
      and(
        eq(schedules.clinicId, scope.clinicId),
        eq(schedules.id, id),
        isNull(schedules.deletedAt),
      ),
    )
    .returning({ id: schedules.id })
  return rows.length === 1
}

export async function countExceptions(
  scope: TenantContext,
  filter: ExceptionFilter,
): Promise<number> {
  const conditions = exceptionConditions(scope, filter)
  const [row] = await scope.orm
    .select({ total: count() })
    .from(scheduleExceptions)
    .where(and(...conditions))
  return Number(row?.total ?? 0)
}

function exceptionConditions(
  scope: TenantContext,
  filter: ExceptionFilter,
): SQL[] {
  const conditions: SQL[] = [
    eq(scheduleExceptions.clinicId, scope.clinicId),
    isNull(scheduleExceptions.deletedAt),
  ]
  if (filter.providerId !== undefined) {
    conditions.push(eq(scheduleExceptions.providerId, filter.providerId))
  }
  if (filter.branchId !== undefined) {
    conditions.push(eq(scheduleExceptions.branchId, filter.branchId))
  }
  if (filter.date !== undefined) {
    conditions.push(eq(scheduleExceptions.date, filter.date))
  }
  return conditions
}

export async function listExceptions(
  scope: TenantContext,
  filter: ExceptionFilter,
  page: { page: number; pageSize: number },
): Promise<ExceptionRow[]> {
  const { limit, offset } = pageOf(page.page, page.pageSize)
  const rows = await scope.orm
    .select(exceptionColumns)
    .from(scheduleExceptions)
    .where(and(...exceptionConditions(scope, filter)))
    .orderBy(asc(scheduleExceptions.id))
    .limit(limit)
    .offset(offset)
  return rows.map(exceptionRow)
}

export async function findException(
  scope: TenantContext,
  id: Id,
): Promise<ExceptionRow | undefined> {
  const [row] = await scope.orm
    .select(exceptionColumns)
    .from(scheduleExceptions)
    .where(
      and(
        eq(scheduleExceptions.clinicId, scope.clinicId),
        eq(scheduleExceptions.id, id),
        isNull(scheduleExceptions.deletedAt),
      ),
    )
    .limit(1)
  return row === undefined ? undefined : exceptionRow(row)
}

// Active extras of one provider on one date, in any branch.
export async function extrasFor(
  scope: TenantContext,
  providerId: Id,
  date: string,
): Promise<ExceptionRow[]> {
  const rows = await scope.orm
    .select(exceptionColumns)
    .from(scheduleExceptions)
    .where(
      and(
        eq(scheduleExceptions.clinicId, scope.clinicId),
        eq(scheduleExceptions.providerId, providerId),
        eq(scheduleExceptions.date, date),
        eq(scheduleExceptions.kind, "extra"),
        isNull(scheduleExceptions.deletedAt),
      ),
    )
  return rows.map(exceptionRow)
}

export async function insertException(
  scope: TenantContext,
  row: {
    id: Id
    providerId: Id
    branchId: Id
    date: string
    kind: ExceptionKind
    startTime: string | null
    endTime: string | null
    reason: string | null
    now: Instant
  },
): Promise<ExceptionRow> {
  const [inserted] = await scope.orm
    .insert(scheduleExceptions)
    .values({
      id: row.id,
      clinicId: scope.clinicId,
      providerId: row.providerId,
      branchId: row.branchId,
      date: row.date,
      kind: row.kind,
      startTime: row.startTime,
      endTime: row.endTime,
      reason: row.reason,
      createdAt: row.now,
      updatedAt: row.now,
    })
    .returning(exceptionColumns)
  if (inserted === undefined) throw new Error("Failed to insert exception")
  return exceptionRow(inserted)
}

export async function updateException(
  scope: TenantContext,
  id: Id,
  changes: {
    date: string
    kind: ExceptionKind
    startTime: string | null
    endTime: string | null
    reason: string | null
    updatedAt: Instant
  },
): Promise<ExceptionRow | undefined> {
  const [row] = await scope.orm
    .update(scheduleExceptions)
    .set(changes)
    .where(
      and(
        eq(scheduleExceptions.clinicId, scope.clinicId),
        eq(scheduleExceptions.id, id),
        isNull(scheduleExceptions.deletedAt),
      ),
    )
    .returning(exceptionColumns)
  return row === undefined ? undefined : exceptionRow(row)
}

export async function softDeleteException(
  scope: TenantContext,
  id: Id,
  now: Instant,
): Promise<boolean> {
  const rows = await scope.orm
    .update(scheduleExceptions)
    .set({ deletedAt: now, updatedAt: now })
    .where(
      and(
        eq(scheduleExceptions.clinicId, scope.clinicId),
        eq(scheduleExceptions.id, id),
        isNull(scheduleExceptions.deletedAt),
      ),
    )
    .returning({ id: scheduleExceptions.id })
  return rows.length === 1
}

// Booked or confirmed appointments of one provider and branch on one Cairo date.
export async function countBookedOn(
  scope: TenantContext,
  providerId: Id,
  branchId: Id,
  date: string,
): Promise<number> {
  const [row] = await scope.orm
    .select({ total: count() })
    .from(appointments)
    .where(
      and(
        eq(appointments.clinicId, scope.clinicId),
        eq(appointments.providerId, providerId),
        eq(appointments.branchId, branchId),
        isNull(appointments.deletedAt),
        inArray(appointments.status, ["booked", "confirmed"]),
        sql`(${appointments.startsAt} AT TIME ZONE 'Africa/Cairo')::date = ${date}::date`,
      ),
    )
  return Number(row?.total ?? 0)
}

// Audit keys are field names only. Values and free text never reach audit.
export async function writeAudit(
  scope: TenantContext,
  event: AuditWrite,
): Promise<void> {
  await scope.orm.insert(auditLog).values({
    id: event.id,
    clinicId: scope.clinicId,
    actorId: scope.userId,
    entity: event.entity,
    entityId: event.entityId,
    action: event.action,
    diffJson: { fields: [...event.fields] },
    createdAt: event.createdAt,
  })
}
