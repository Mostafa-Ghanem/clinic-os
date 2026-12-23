import { clinics } from "@clinic-os/db/schema/locations"
import { patients } from "@clinic-os/db/schema/patients"
import { reminderPreferences } from "@clinic-os/db/schema/reminder-preferences"
import { appointments } from "@clinic-os/db/schema/scheduling"
import {
  type WaitlistEntryStatus,
  type WaitlistOfferStatus,
  waitlistEntries,
  waitlistOffers,
} from "@clinic-os/db/schema/waitlist"
import type { Id, Instant } from "@clinic-os/shared/base"
import {
  and,
  asc,
  count,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lte,
  notExists,
} from "drizzle-orm"
import type { PublishedClinicContext } from "../booking/scope.ts"

type Scope = PublishedClinicContext

const liveEntry = (scope: Scope, id: Id) =>
  and(eq(waitlistEntries.clinicId, scope.clinicId), eq(waitlistEntries.id, id))

export async function findContactablePatient(scope: Scope, patientId: Id) {
  const [row] = await scope.orm
    .select({ phoneE164: patients.phoneE164 })
    .from(patients)
    .where(
      and(
        eq(patients.clinicId, scope.clinicId),
        eq(patients.id, patientId),
        isNull(patients.deletedAt),
      ),
    )
    .limit(1)
  return row
}

export async function insertEntry(
  scope: Scope,
  row: typeof waitlistEntries.$inferInsert,
): Promise<void> {
  await scope.orm.insert(waitlistEntries).values(row)
}

export async function lockEntry(scope: Scope, id: Id) {
  const [row] = await scope.orm
    .select()
    .from(waitlistEntries)
    .where(liveEntry(scope, id))
    .limit(1)
    .for("update")
  return row
}

export async function setEntryStatus(
  scope: Scope,
  id: Id,
  status: WaitlistEntryStatus,
  now: Instant,
): Promise<void> {
  await scope.orm
    .update(waitlistEntries)
    .set({ status, updatedAt: now })
    .where(liveEntry(scope, id))
}

export async function listEntries(
  scope: Scope,
  status: WaitlistEntryStatus | undefined,
  page: number,
  pageSize: number,
) {
  const filter = and(
    eq(waitlistEntries.clinicId, scope.clinicId),
    status === undefined ? undefined : eq(waitlistEntries.status, status),
  )
  const rows = await scope.orm
    .select({
      id: waitlistEntries.id,
      patientId: waitlistEntries.patientId,
      patientName: patients.fullName,
      providerId: waitlistEntries.providerId,
      branchId: waitlistEntries.branchId,
      serviceId: waitlistEntries.serviceId,
      dateFrom: waitlistEntries.dateFrom,
      dateTo: waitlistEntries.dateTo,
      status: waitlistEntries.status,
      createdAt: waitlistEntries.createdAt,
    })
    .from(waitlistEntries)
    .innerJoin(
      patients,
      and(
        eq(patients.clinicId, waitlistEntries.clinicId),
        eq(patients.id, waitlistEntries.patientId),
      ),
    )
    .where(filter)
    .orderBy(asc(waitlistEntries.createdAt), asc(waitlistEntries.id))
    .limit(pageSize)
    .offset((page - 1) * pageSize)
  const [total] = await scope.orm
    .select({ value: count() })
    .from(waitlistEntries)
    .where(filter)
  return { rows, total: total?.value ?? 0 }
}

export async function latestOffers(scope: Scope, entryIds: readonly Id[]) {
  if (entryIds.length === 0) return []
  return scope.orm
    .selectDistinctOn([waitlistOffers.entryId])
    .from(waitlistOffers)
    .where(
      and(
        eq(waitlistOffers.clinicId, scope.clinicId),
        inArray(waitlistOffers.entryId, [...entryIds]),
      ),
    )
    .orderBy(
      waitlistOffers.entryId,
      desc(waitlistOffers.createdAt),
      desc(waitlistOffers.id),
    )
}

export interface SlotKey {
  readonly providerId: Id
  readonly branchId: Id
  readonly startsAt: Instant
}

export async function findPendingSlotOffer(scope: Scope, slot: SlotKey) {
  const [row] = await scope.orm
    .select({ id: waitlistOffers.id })
    .from(waitlistOffers)
    .where(
      and(
        eq(waitlistOffers.clinicId, scope.clinicId),
        eq(waitlistOffers.providerId, slot.providerId),
        eq(waitlistOffers.startsAt, slot.startsAt),
        eq(waitlistOffers.status, "pending"),
      ),
    )
    .limit(1)
  return row
}

// Oldest first. Skips rows another transaction is already offering to, people
// who opted out of messages, and people who already passed on this slot.
export async function lockCandidates(
  scope: Scope,
  slot: SlotKey,
  date: string,
) {
  return scope.orm
    .select({
      id: waitlistEntries.id,
      serviceId: waitlistEntries.serviceId,
    })
    .from(waitlistEntries)
    .innerJoin(
      patients,
      and(
        eq(patients.clinicId, waitlistEntries.clinicId),
        eq(patients.id, waitlistEntries.patientId),
        isNull(patients.deletedAt),
        isNotNull(patients.phoneE164),
      ),
    )
    .where(
      and(
        eq(waitlistEntries.clinicId, scope.clinicId),
        eq(waitlistEntries.status, "waiting"),
        eq(waitlistEntries.providerId, slot.providerId),
        eq(waitlistEntries.branchId, slot.branchId),
        lte(waitlistEntries.dateFrom, date),
        gte(waitlistEntries.dateTo, date),
        notExists(
          scope.orm
            .select({ id: reminderPreferences.id })
            .from(reminderPreferences)
            .where(
              and(
                eq(reminderPreferences.clinicId, scope.clinicId),
                eq(reminderPreferences.phoneE164, patients.phoneE164),
                isNotNull(reminderPreferences.stoppedAt),
                isNull(reminderPreferences.deletedAt),
              ),
            ),
        ),
        notExists(
          scope.orm
            .select({ id: waitlistOffers.id })
            .from(waitlistOffers)
            .where(
              and(
                eq(waitlistOffers.clinicId, scope.clinicId),
                eq(waitlistOffers.entryId, waitlistEntries.id),
                eq(waitlistOffers.providerId, slot.providerId),
                eq(waitlistOffers.startsAt, slot.startsAt),
                inArray(waitlistOffers.status, [
                  "declined",
                  "expired",
                  "withdrawn",
                ]),
              ),
            ),
        ),
      ),
    )
    .orderBy(asc(waitlistEntries.createdAt), asc(waitlistEntries.id))
    .limit(10)
    .for("update", { of: waitlistEntries, skipLocked: true })
}

// False when a concurrent transaction already holds this entry or this slot.
export async function insertOffer(
  scope: Scope,
  row: typeof waitlistOffers.$inferInsert,
): Promise<boolean> {
  const rows = await scope.orm
    .insert(waitlistOffers)
    .values(row)
    .onConflictDoNothing()
    .returning({ id: waitlistOffers.id })
  return rows.length === 1
}

export async function findOffer(scope: Scope, id: Id) {
  const [row] = await scope.orm
    .select()
    .from(waitlistOffers)
    .where(
      and(
        eq(waitlistOffers.clinicId, scope.clinicId),
        eq(waitlistOffers.id, id),
      ),
    )
    .limit(1)
  return row
}

export async function lockOffer(scope: Scope, id: Id) {
  const [row] = await scope.orm
    .select()
    .from(waitlistOffers)
    .where(
      and(
        eq(waitlistOffers.clinicId, scope.clinicId),
        eq(waitlistOffers.id, id),
      ),
    )
    .limit(1)
    .for("update")
  return row
}

export async function closeOffer(
  scope: Scope,
  id: Id,
  status: Exclude<WaitlistOfferStatus, "pending">,
  now: Instant,
  appointmentId: Id | null = null,
): Promise<void> {
  await scope.orm
    .update(waitlistOffers)
    .set({ status, appointmentId, updatedAt: now })
    .where(
      and(
        eq(waitlistOffers.clinicId, scope.clinicId),
        eq(waitlistOffers.id, id),
        eq(waitlistOffers.status, "pending"),
      ),
    )
}

export async function findPendingEntryOffer(scope: Scope, entryId: Id) {
  const [row] = await scope.orm
    .select()
    .from(waitlistOffers)
    .where(
      and(
        eq(waitlistOffers.clinicId, scope.clinicId),
        eq(waitlistOffers.entryId, entryId),
        eq(waitlistOffers.status, "pending"),
      ),
    )
    .limit(1)
    .for("update")
  return row
}

export async function listExpiredOffers(scope: Scope, now: Instant) {
  return scope.orm
    .select({ id: waitlistOffers.id, entryId: waitlistOffers.entryId })
    .from(waitlistOffers)
    .where(
      and(
        eq(waitlistOffers.clinicId, scope.clinicId),
        eq(waitlistOffers.status, "pending"),
        lte(waitlistOffers.expiresAt, now),
      ),
    )
    .orderBy(asc(waitlistOffers.expiresAt))
    .limit(100)
}

export async function findCancelledSlot(scope: Scope, appointmentId: Id) {
  const [row] = await scope.orm
    .select({
      providerId: appointments.providerId,
      branchId: appointments.branchId,
      startsAt: appointments.startsAt,
    })
    .from(appointments)
    .where(
      and(
        eq(appointments.clinicId, scope.clinicId),
        eq(appointments.id, appointmentId),
      ),
    )
    .limit(1)
  return row
}

// Claims unsent offers with a lease so two senders never work the same one.
export async function claimUnsentOffers(
  scope: Scope,
  now: Instant,
  leaseUntil: Instant,
) {
  const rows = await scope.orm
    .select({
      id: waitlistOffers.id,
      entryId: waitlistOffers.entryId,
      startsAt: waitlistOffers.startsAt,
      attempts: waitlistOffers.sendAttempts,
      phoneE164: patients.phoneE164,
      clinicName: clinics.name,
      clinicSlug: clinics.slug,
      channel: clinics.reminderChannel,
      smsFallback: clinics.smsFallback,
    })
    .from(waitlistOffers)
    .innerJoin(
      waitlistEntries,
      and(
        eq(waitlistEntries.clinicId, waitlistOffers.clinicId),
        eq(waitlistEntries.id, waitlistOffers.entryId),
      ),
    )
    .innerJoin(
      patients,
      and(
        eq(patients.clinicId, waitlistEntries.clinicId),
        eq(patients.id, waitlistEntries.patientId),
      ),
    )
    .innerJoin(clinics, eq(clinics.id, waitlistOffers.clinicId))
    .where(
      and(
        eq(waitlistOffers.clinicId, scope.clinicId),
        eq(waitlistOffers.status, "pending"),
        eq(waitlistOffers.sendStatus, "pending"),
        lte(waitlistOffers.nextSendAt, now),
        // An opt-out received after the offer was made still applies.
        notExists(
          scope.orm
            .select({ id: reminderPreferences.id })
            .from(reminderPreferences)
            .where(
              and(
                eq(reminderPreferences.clinicId, scope.clinicId),
                eq(reminderPreferences.phoneE164, patients.phoneE164),
                isNotNull(reminderPreferences.stoppedAt),
                isNull(reminderPreferences.deletedAt),
              ),
            ),
        ),
      ),
    )
    .orderBy(asc(waitlistOffers.createdAt))
    .limit(50)
    .for("update", { of: waitlistOffers, skipLocked: true })
  for (const row of rows) {
    await scope.orm
      .update(waitlistOffers)
      .set({ nextSendAt: leaseUntil, updatedAt: now })
      .where(
        and(
          eq(waitlistOffers.clinicId, scope.clinicId),
          eq(waitlistOffers.id, row.id),
        ),
      )
  }
  return rows
}

export async function recordSend(
  scope: Scope,
  id: Id,
  patch: {
    readonly sendStatus: "pending" | "sent" | "failed"
    readonly sendAttempts: number
    readonly nextSendAt: Instant
    readonly providerMsgId?: string
  },
  now: Instant,
): Promise<void> {
  await scope.orm
    .update(waitlistOffers)
    .set({ ...patch, updatedAt: now })
    .where(
      and(
        eq(waitlistOffers.clinicId, scope.clinicId),
        eq(waitlistOffers.id, id),
      ),
    )
}
