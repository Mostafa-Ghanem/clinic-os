import {
  appointmentEvents,
  queueEntries,
} from "@clinic-os/db/schema/appointment-records"
import { type AuditAction, auditLog } from "@clinic-os/db/schema/audit"
import { branches } from "@clinic-os/db/schema/locations"
import {
  type AppointmentSource,
  type AppointmentStatus,
  appointments,
} from "@clinic-os/db/schema/scheduling"
import { providers } from "@clinic-os/db/schema/staff"
import type { Id, Instant } from "@clinic-os/shared/base"
import { cairoDate, cairoDayBounds } from "@clinic-os/shared/free-slots"
import { and, desc, eq, gte, isNotNull, isNull, lt, sql } from "drizzle-orm"
import type { TenantContext } from "../../lib/tenancy.ts"
import type { AppointmentWriteScope } from "./repo.ts"

export interface LockedAppointment {
  readonly id: Id
  readonly patientId: Id
  readonly providerId: Id
  readonly providerUserId: Id
  readonly serviceId: Id
  readonly branchId: Id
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

export interface AppointmentPersistedPatch {
  readonly status?: AppointmentStatus
  readonly startsAt?: Instant
  readonly endsAt?: Instant
  readonly notes?: string | null
}

export interface AppointmentEventInput {
  readonly id: Id
  readonly appointmentId: Id
  readonly fromStatus: AppointmentStatus | null
  readonly toStatus: AppointmentStatus
  readonly at: Instant
}

export interface AppointmentAuditInput {
  readonly id: Id
  readonly entityId: Id
  readonly action: AuditAction
  readonly diffJson: Record<string, unknown>
  readonly createdAt: Instant
}

function toUtcInstant(value: string): Instant {
  const normalized = value.replace(" ", "T").replace(/([+-][0-9]{2})$/, "$1:00")
  const parsed = new Date(normalized)
  if (Number.isNaN(parsed.getTime())) {
    throw new Error("Invalid database timestamp")
  }
  return parsed.toISOString()
}

function invariant(message: string): Error {
  return new Error(`Invariant violated: ${message}`)
}

export async function lockAppointment(
  scope: AppointmentWriteScope,
  id: Id,
): Promise<LockedAppointment | undefined> {
  const [discovered] = await scope.orm
    .select({ branchId: appointments.branchId })
    .from(appointments)
    .where(
      and(
        eq(appointments.clinicId, scope.clinicId),
        eq(appointments.id, id),
        isNull(appointments.deletedAt),
      ),
    )
    .limit(1)
  if (discovered === undefined) {
    return undefined
  }

  // Branch row first, then appointment: the one lock order used by every PATCH.
  const [branch] = await scope.orm
    .select({ id: branches.id })
    .from(branches)
    .where(
      and(
        eq(branches.clinicId, scope.clinicId),
        eq(branches.id, discovered.branchId),
        isNull(branches.deletedAt),
      ),
    )
    .limit(1)
    .for("no key update")
  if (branch === undefined) {
    return undefined
  }

  const [row] = await scope.orm
    .select({
      id: appointments.id,
      patientId: appointments.patientId,
      providerId: appointments.providerId,
      providerUserId: providers.userId,
      serviceId: appointments.serviceId,
      branchId: appointments.branchId,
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
      providers,
      and(
        eq(providers.clinicId, appointments.clinicId),
        eq(providers.id, appointments.providerId),
      ),
    )
    .where(
      and(
        eq(appointments.clinicId, scope.clinicId),
        eq(appointments.id, id),
        eq(appointments.branchId, discovered.branchId),
        isNull(appointments.deletedAt),
      ),
    )
    .limit(1)
    .for("update", { of: appointments })
  if (row === undefined) {
    return undefined
  }

  return {
    ...row,
    roomId: row.roomId ?? null,
    notes: row.notes ?? null,
    startsAt: toUtcInstant(row.startsAt),
    endsAt: toUtcInstant(row.endsAt),
    createdAt: toUtcInstant(row.createdAt),
    updatedAt: toUtcInstant(row.updatedAt),
  }
}

export async function updateAppointment(
  scope: AppointmentWriteScope,
  id: Id,
  patch: AppointmentPersistedPatch,
  updatedAt: Instant,
): Promise<void> {
  const values: Partial<typeof appointments.$inferInsert> = { updatedAt }
  if (patch.status !== undefined) values.status = patch.status
  if (patch.startsAt !== undefined) values.startsAt = patch.startsAt
  if (patch.endsAt !== undefined) values.endsAt = patch.endsAt
  if (patch.notes !== undefined) values.notes = patch.notes

  const rows = await scope.orm
    .update(appointments)
    .set(values)
    .where(
      and(
        eq(appointments.clinicId, scope.clinicId),
        eq(appointments.id, id),
        isNull(appointments.deletedAt),
      ),
    )
    .returning({ id: appointments.id })
  if (rows.length !== 1) {
    throw invariant("locked appointment missing during update")
  }
}

export async function appendEvent(
  scope: TenantContext,
  event: AppointmentEventInput,
): Promise<void> {
  return appendEventWithActor(scope, event, scope.userId)
}

export async function appendSystemEvent(
  scope: AppointmentWriteScope,
  event: AppointmentEventInput,
): Promise<void> {
  return appendEventWithActor(scope, event, null)
}

async function appendEventWithActor(
  scope: AppointmentWriteScope,
  event: AppointmentEventInput,
  actorId: Id | null,
): Promise<void> {
  await scope.orm.insert(appointmentEvents).values({
    id: event.id,
    clinicId: scope.clinicId,
    appointmentId: event.appointmentId,
    fromStatus: event.fromStatus,
    toStatus: event.toStatus,
    actorId,
    at: event.at,
  })
}

export async function appendAudit(
  scope: TenantContext,
  event: AppointmentAuditInput,
): Promise<void> {
  return appendAuditWithActor(scope, event, scope.userId)
}

export async function appendSystemAudit(
  scope: AppointmentWriteScope,
  event: AppointmentAuditInput,
): Promise<void> {
  return appendAuditWithActor(scope, event, null)
}

async function appendAuditWithActor(
  scope: AppointmentWriteScope,
  event: AppointmentAuditInput,
  actorId: Id | null,
): Promise<void> {
  await scope.orm.insert(auditLog).values({
    id: event.id,
    clinicId: scope.clinicId,
    actorId,
    entity: "appointment",
    entityId: event.entityId,
    action: event.action,
    diffJson: event.diffJson,
    createdAt: event.createdAt,
  })
}

// The newest move to done in this clinic's log: who, in what role, and when.
export async function findEnding(scope: TenantContext, appointmentId: Id) {
  const [row] = await scope.orm
    .select({
      actorId: auditLog.actorId,
      diffJson: auditLog.diffJson,
      at: auditLog.createdAt,
    })
    .from(auditLog)
    .where(
      and(
        eq(auditLog.clinicId, scope.clinicId),
        eq(auditLog.entity, "appointment"),
        eq(auditLog.entityId, appointmentId),
        eq(auditLog.action, "status_change"),
        sql`${auditLog.diffJson} ->> 'toStatus' = 'done'`,
      ),
    )
    .orderBy(desc(auditLog.createdAt), desc(auditLog.id))
    .limit(1)
  return row
}

export interface EnqueueInput {
  readonly id: Id
  readonly appointmentId: Id
  readonly now: Instant
}

// Callers hold the branch lock from lockAppointment, which serializes allocation.
export async function enqueue(
  scope: TenantContext,
  input: EnqueueInput,
): Promise<number> {
  const [target] = await scope.orm
    .select({
      branchId: appointments.branchId,
      startsAt: appointments.startsAt,
    })
    .from(appointments)
    .where(
      and(
        eq(appointments.clinicId, scope.clinicId),
        eq(appointments.id, input.appointmentId),
      ),
    )
    .limit(1)
  if (target === undefined) {
    throw invariant("enqueue target appointment missing")
  }

  const day = cairoDayBounds(cairoDate(toUtcInstant(target.startsAt)))
  const [maxRow] = await scope.orm
    .select({
      maxPosition: sql<number>`COALESCE(MAX(${queueEntries.position}), 0)`,
    })
    .from(queueEntries)
    .innerJoin(
      appointments,
      and(
        eq(appointments.clinicId, queueEntries.clinicId),
        eq(appointments.id, queueEntries.appointmentId),
      ),
    )
    .where(
      and(
        eq(queueEntries.clinicId, scope.clinicId),
        eq(appointments.branchId, target.branchId),
        gte(appointments.startsAt, day.startsAt),
        lt(appointments.startsAt, day.endsAt),
      ),
    )
  const position = Number(maxRow?.maxPosition ?? 0) + 1

  await scope.orm.insert(queueEntries).values({
    id: input.id,
    clinicId: scope.clinicId,
    appointmentId: input.appointmentId,
    position,
    createdAt: input.now,
    updatedAt: input.now,
  })
  return position
}

export async function enter(
  scope: TenantContext,
  appointmentId: Id,
  now: Instant,
): Promise<void> {
  const rows = await scope.orm
    .update(queueEntries)
    .set({ calledAt: now, enteredAt: now, updatedAt: now })
    .where(
      and(
        eq(queueEntries.clinicId, scope.clinicId),
        eq(queueEntries.appointmentId, appointmentId),
        isNull(queueEntries.deletedAt),
        isNull(queueEntries.enteredAt),
        isNull(queueEntries.leftAt),
      ),
    )
    .returning({ id: queueEntries.id })
  if (rows.length !== 1) {
    throw invariant("waiting queue entry missing during enter")
  }
}

export async function finish(
  scope: TenantContext,
  appointmentId: Id,
  now: Instant,
): Promise<void> {
  const rows = await scope.orm
    .update(queueEntries)
    .set({ leftAt: now, updatedAt: now })
    .where(
      and(
        eq(queueEntries.clinicId, scope.clinicId),
        eq(queueEntries.appointmentId, appointmentId),
        isNull(queueEntries.deletedAt),
        isNotNull(queueEntries.enteredAt),
        isNull(queueEntries.leftAt),
      ),
    )
    .returning({ id: queueEntries.id })
  if (rows.length !== 1) {
    throw invariant("entered queue entry missing during finish")
  }
}

// Soft delete only: queue rows are never removed physically.
export async function removeWaiting(
  scope: TenantContext,
  appointmentId: Id,
  now: Instant,
): Promise<void> {
  const rows = await scope.orm
    .update(queueEntries)
    .set({ deletedAt: now, updatedAt: now })
    .where(
      and(
        eq(queueEntries.clinicId, scope.clinicId),
        eq(queueEntries.appointmentId, appointmentId),
        isNull(queueEntries.deletedAt),
        isNull(queueEntries.enteredAt),
        isNull(queueEntries.leftAt),
      ),
    )
    .returning({ id: queueEntries.id })
  if (rows.length !== 1) {
    throw invariant("waiting queue entry missing during removal")
  }
}
