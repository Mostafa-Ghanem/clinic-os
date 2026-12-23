import { patients } from "@clinic-os/db/schema/patients"
import {
  type PrevisitStatus,
  previsitForms,
} from "@clinic-os/db/schema/previsit-forms"
import { appointments } from "@clinic-os/db/schema/scheduling"
import type { Id, Instant } from "@clinic-os/shared/base"
import type { PrevisitAnswers } from "@clinic-os/shared/previsit"
import { and, asc, count, desc, eq, inArray, isNull } from "drizzle-orm"
import type { PublishedClinicContext } from "../booking/scope.ts"

type Scope = PublishedClinicContext

export async function findFormAppointment(scope: Scope, appointmentId: Id) {
  const [row] = await scope.orm
    .select({
      patientId: appointments.patientId,
      status: appointments.status,
      startsAt: appointments.startsAt,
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
    .where(
      and(
        eq(appointments.clinicId, scope.clinicId),
        eq(appointments.id, appointmentId),
        isNull(appointments.deletedAt),
      ),
    )
    .limit(1)
    .for("share", { of: appointments })
  return row
}

export async function revokeIssued(
  scope: Scope,
  appointmentId: Id,
  now: Instant,
): Promise<void> {
  await scope.orm
    .update(previsitForms)
    .set({ status: "revoked", updatedAt: now })
    .where(
      and(
        eq(previsitForms.clinicId, scope.clinicId),
        eq(previsitForms.appointmentId, appointmentId),
        eq(previsitForms.status, "issued"),
      ),
    )
}

export async function insertForm(
  scope: Scope,
  row: {
    readonly id: Id
    readonly appointmentId: Id
    readonly patientId: Id
    readonly tokenDigest: Buffer
    readonly expiresAt: Instant
    readonly createdBy: Id
    readonly now: Instant
  },
): Promise<void> {
  const { now, ...values } = row
  await scope.orm.insert(previsitForms).values({
    ...values,
    clinicId: scope.clinicId,
    createdAt: now,
    updatedAt: now,
  })
}

export async function lockFormByDigest(scope: Scope, digest: Buffer) {
  const [row] = await scope.orm
    .select()
    .from(previsitForms)
    .where(
      and(
        eq(previsitForms.clinicId, scope.clinicId),
        eq(previsitForms.tokenDigest, digest),
      ),
    )
    .limit(1)
    .for("update")
  return row
}

export async function lockFormById(scope: Scope, id: Id) {
  const [row] = await scope.orm
    .select()
    .from(previsitForms)
    .where(
      and(eq(previsitForms.clinicId, scope.clinicId), eq(previsitForms.id, id)),
    )
    .limit(1)
    .for("update")
  return row
}

// The newest form that staff can still act on or read.
export async function findLatestForm(scope: Scope, appointmentId: Id) {
  const [row] = await scope.orm
    .select()
    .from(previsitForms)
    .where(
      and(
        eq(previsitForms.clinicId, scope.clinicId),
        eq(previsitForms.appointmentId, appointmentId),
        inArray(previsitForms.status, [
          "issued",
          "submitted",
          "accepted",
          "rejected",
        ]),
      ),
    )
    .orderBy(desc(previsitForms.createdAt), desc(previsitForms.id))
    .limit(1)
  return row
}

export async function listSubmittedForms(
  scope: Scope,
  page: number,
  pageSize: number,
) {
  const filter = and(
    eq(previsitForms.clinicId, scope.clinicId),
    eq(previsitForms.status, "submitted"),
  )
  const rows = await scope.orm
    .select()
    .from(previsitForms)
    .where(filter)
    .orderBy(asc(previsitForms.submittedAt), asc(previsitForms.id))
    .limit(pageSize)
    .offset((page - 1) * pageSize)
  const [total] = await scope.orm
    .select({ value: count() })
    .from(previsitForms)
    .where(filter)
  return { rows, total: total?.value ?? 0 }
}

export async function markSubmitted(
  scope: Scope,
  id: Id,
  answers: PrevisitAnswers,
  now: Instant,
): Promise<void> {
  await scope.orm
    .update(previsitForms)
    .set({
      status: "submitted",
      answers,
      submittedAt: now,
      updatedAt: now,
    })
    .where(
      and(eq(previsitForms.clinicId, scope.clinicId), eq(previsitForms.id, id)),
    )
}

export async function markReviewed(
  scope: Scope,
  id: Id,
  status: Extract<PrevisitStatus, "accepted" | "rejected">,
  reviewedBy: Id,
  now: Instant,
): Promise<void> {
  await scope.orm
    .update(previsitForms)
    .set({ status, reviewedBy, reviewedAt: now, updatedAt: now })
    .where(
      and(eq(previsitForms.clinicId, scope.clinicId), eq(previsitForms.id, id)),
    )
}
