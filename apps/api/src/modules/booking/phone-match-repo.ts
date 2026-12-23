import { auditLog } from "@clinic-os/db/schema/audit"
import { charges } from "@clinic-os/db/schema/billing"
import { bookingDeposits } from "@clinic-os/db/schema/booking-deposits"
import { bookingPhoneMatches } from "@clinic-os/db/schema/booking-phone-matches"
import { patients } from "@clinic-os/db/schema/patients"
import { previsitForms } from "@clinic-os/db/schema/previsit-forms"
import { appointments } from "@clinic-os/db/schema/scheduling"
import { visits } from "@clinic-os/db/schema/visits"
import type { Id, Instant } from "@clinic-os/shared/base"
import { and, asc, desc, eq, gte, inArray, isNull, ne, or } from "drizzle-orm"
import { alias } from "drizzle-orm/pg-core"
import type { TenantContext } from "../../lib/tenancy.ts"

export type PhoneMatchRow = typeof bookingPhoneMatches.$inferSelect

const OPEN_STATUSES = ["booked", "confirmed", "arrived"] as const

// Pending matches, plus recently resolved ones that can still be undone.
export async function listMatches(
  scope: TenantContext,
  resolvedSince: Instant,
) {
  const newPatient = alias(patients, "new_patient")
  const matchedPatient = alias(patients, "matched_patient")
  return scope.orm
    .select({
      id: bookingPhoneMatches.id,
      appointmentId: bookingPhoneMatches.appointmentId,
      bookingCode: appointments.bookingCode,
      startsAt: appointments.startsAt,
      newPatientId: bookingPhoneMatches.newPatientId,
      newPatientName: newPatient.fullName,
      newPatientPhone: newPatient.phoneE164,
      matchedPatientId: bookingPhoneMatches.matchedPatientId,
      matchedPatientName: matchedPatient.fullName,
      matchedPatientPhone: matchedPatient.phoneE164,
      matchedPatientBirthDate: matchedPatient.birthDate,
      status: bookingPhoneMatches.status,
      createdAt: bookingPhoneMatches.createdAt,
    })
    .from(bookingPhoneMatches)
    .innerJoin(
      appointments,
      and(
        eq(appointments.clinicId, bookingPhoneMatches.clinicId),
        eq(appointments.id, bookingPhoneMatches.appointmentId),
      ),
    )
    .innerJoin(
      newPatient,
      and(
        eq(newPatient.clinicId, bookingPhoneMatches.clinicId),
        eq(newPatient.id, bookingPhoneMatches.newPatientId),
      ),
    )
    .innerJoin(
      matchedPatient,
      and(
        eq(matchedPatient.clinicId, bookingPhoneMatches.clinicId),
        eq(matchedPatient.id, bookingPhoneMatches.matchedPatientId),
      ),
    )
    .where(
      and(
        eq(bookingPhoneMatches.clinicId, scope.clinicId),
        or(
          eq(bookingPhoneMatches.status, "pending"),
          and(
            gte(bookingPhoneMatches.resolvedAt, resolvedSince),
            inArray(appointments.status, [...OPEN_STATUSES]),
          ),
        ),
      ),
    )
    .orderBy(desc(bookingPhoneMatches.createdAt), desc(bookingPhoneMatches.id))
    .limit(100)
}

export async function findMatchAppointment(
  scope: TenantContext,
  matchId: Id,
): Promise<Id | undefined> {
  const [row] = await scope.orm
    .select({ appointmentId: bookingPhoneMatches.appointmentId })
    .from(bookingPhoneMatches)
    .where(
      and(
        eq(bookingPhoneMatches.clinicId, scope.clinicId),
        eq(bookingPhoneMatches.id, matchId),
      ),
    )
    .limit(1)
  return row?.appointmentId
}

export async function lockMatches(
  scope: TenantContext,
  appointmentId: Id,
): Promise<readonly PhoneMatchRow[]> {
  return scope.orm
    .select()
    .from(bookingPhoneMatches)
    .where(
      and(
        eq(bookingPhoneMatches.clinicId, scope.clinicId),
        eq(bookingPhoneMatches.appointmentId, appointmentId),
      ),
    )
    .orderBy(asc(bookingPhoneMatches.id))
    .for("update")
}

// Shared locks keep both phones as they are until the link is committed.
export async function lockPatientPhones(
  scope: TenantContext,
  patientIds: readonly Id[],
): Promise<ReadonlyMap<Id, string | null>> {
  const rows = await scope.orm
    .select({ id: patients.id, phoneE164: patients.phoneE164 })
    .from(patients)
    .where(
      and(
        eq(patients.clinicId, scope.clinicId),
        inArray(patients.id, [...patientIds]),
        isNull(patients.deletedAt),
      ),
    )
    .orderBy(asc(patients.id))
    .for("share")
  return new Map(rows.map((row) => [row.id, row.phoneE164]))
}

// Visits, charges and pre-visit forms name the patient together with the
// appointment, and a paid deposit sits on the patient's account. None of them
// can follow a move.
export async function hasPatientRecords(
  scope: TenantContext,
  appointmentId: Id,
): Promise<boolean> {
  const [visit] = await scope.orm
    .select({ id: visits.id })
    .from(visits)
    .where(
      and(
        eq(visits.clinicId, scope.clinicId),
        eq(visits.appointmentId, appointmentId),
      ),
    )
    .limit(1)
  if (visit !== undefined) return true
  const [charge] = await scope.orm
    .select({ id: charges.id })
    .from(charges)
    .where(
      and(
        eq(charges.clinicId, scope.clinicId),
        eq(charges.appointmentId, appointmentId),
      ),
    )
    .limit(1)
  if (charge !== undefined) return true
  const [form] = await scope.orm
    .select({ id: previsitForms.id })
    .from(previsitForms)
    .where(
      and(
        eq(previsitForms.clinicId, scope.clinicId),
        eq(previsitForms.appointmentId, appointmentId),
      ),
    )
    .limit(1)
  if (form !== undefined) return true
  const [deposit] = await scope.orm
    .select({ id: bookingDeposits.id })
    .from(bookingDeposits)
    .where(
      and(
        eq(bookingDeposits.clinicId, scope.clinicId),
        eq(bookingDeposits.appointmentId, appointmentId),
        eq(bookingDeposits.status, "paid"),
      ),
    )
    .limit(1)
  return deposit !== undefined
}

export async function moveAppointment(
  scope: TenantContext,
  input: {
    readonly appointmentId: Id
    readonly fromPatientId: Id
    readonly toPatientId: Id
    readonly now: Instant
  },
): Promise<boolean> {
  const rows = await scope.orm
    .update(appointments)
    .set({ patientId: input.toPatientId, updatedAt: input.now })
    .where(
      and(
        eq(appointments.clinicId, scope.clinicId),
        eq(appointments.id, input.appointmentId),
        eq(appointments.patientId, input.fromPatientId),
        ne(appointments.patientId, input.toPatientId),
        isNull(appointments.deletedAt),
      ),
    )
    .returning({ id: appointments.id })
  return rows.length === 1
}

export async function setMatchStatus(
  scope: TenantContext,
  matchIds: readonly Id[],
  status: PhoneMatchRow["status"],
  now: Instant,
): Promise<void> {
  if (matchIds.length === 0) return
  const pending = status === "pending"
  await scope.orm
    .update(bookingPhoneMatches)
    .set({
      status,
      resolvedBy: pending ? null : scope.userId,
      resolvedAt: pending ? null : now,
      updatedAt: now,
    })
    .where(
      and(
        eq(bookingPhoneMatches.clinicId, scope.clinicId),
        inArray(bookingPhoneMatches.id, [...matchIds]),
      ),
    )
}

export async function appendMatchAudit(
  scope: TenantContext,
  input: {
    readonly id: Id
    readonly appointmentId: Id
    readonly diffJson: Record<string, unknown>
    readonly now: Instant
  },
): Promise<void> {
  await scope.orm.insert(auditLog).values({
    id: input.id,
    clinicId: scope.clinicId,
    actorId: scope.userId,
    entity: "appointment",
    entityId: input.appointmentId,
    action: "update",
    diffJson: input.diffJson,
    createdAt: input.now,
  })
}
