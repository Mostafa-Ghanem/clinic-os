import { createHash, randomBytes } from "node:crypto"
import type { Database } from "@clinic-os/db/db"
import type { Id } from "@clinic-os/shared/base"
import { hasPermission } from "@clinic-os/shared/permissions"
import {
  type PrevisitForm,
  type PrevisitLink,
  type PrevisitReview,
  type PrevisitView,
  previsitAnswersSchema,
  previsitFormSchema,
  type previsitSubmitRequestSchema,
} from "@clinic-os/shared/previsit"
import { v7 as uuidv7 } from "uuid"
import type { z } from "zod"
import { AppError } from "../../lib/http.ts"
import type { TenantContext } from "../../lib/tenancy.ts"
import { recordMedicalAccess } from "../medical-access/service.ts"
import { insertLinkAudit, toInstant } from "../patient-links/audit-repo.ts"
import {
  type LinkClinicContext,
  withLinkClinic,
} from "../patient-links/scope.ts"
import { createPatientsService } from "../patients/service.ts"
import {
  findFormAppointment,
  findLatestForm,
  insertForm,
  listSubmittedForms,
  lockFormByDigest,
  lockFormById,
  markReviewed,
  markSubmitted,
  revokeIssued,
} from "./repo.ts"

// A link lives until the appointment starts, and never longer than this.
export const PREVISIT_LINK_MAX_MS = 7 * 24 * 60 * 60_000

type FormRow = NonNullable<Awaited<ReturnType<typeof findLatestForm>>>

export interface PrevisitServiceDeps {
  readonly clock?: () => Date
  readonly newId?: () => Id
}

const digestOf = (token: string): Buffer =>
  createHash("sha256").update(token).digest()

function toForm(row: FormRow, includeMedical: boolean): PrevisitForm {
  const answers =
    row.answers === null ? null : previsitAnswersSchema.parse(row.answers)
  return previsitFormSchema.parse({
    id: row.id,
    appointmentId: row.appointmentId,
    patientId: row.patientId,
    status: row.status,
    expiresAt: toInstant(row.expiresAt),
    submittedAt: row.submittedAt === null ? null : toInstant(row.submittedAt),
    reviewedAt: row.reviewedAt === null ? null : toInstant(row.reviewedAt),
    details: answers?.details ?? null,
    medical: includeMedical ? (answers?.medical ?? null) : null,
  })
}

function isOpenFormConflict(error: unknown): boolean {
  let current: unknown = error
  while (typeof current === "object" && current !== null) {
    const record = current as { code?: unknown; cause?: unknown }
    if (record.code === "23505") return true
    current = record.cause
  }
  return false
}

export function createPrevisitService(deps: PrevisitServiceDeps = {}) {
  const clock = deps.clock ?? (() => new Date())
  const newId = deps.newId ?? (() => uuidv7())
  const patients = createPatientsService({ clock, newId })

  // Everything a patient link can reach. Every failure looks the same.
  async function openForm(scope: LinkClinicContext, token: string) {
    const now = clock().toISOString()
    const form = await lockFormByDigest(scope, digestOf(token))
    if (
      form?.status !== "issued" ||
      Date.parse(toInstant(form.expiresAt)) <= Date.parse(now)
    ) {
      throw new AppError("VALIDATION_ERROR")
    }
    const appointment = await findFormAppointment(scope, form.appointmentId)
    if (
      appointment === undefined ||
      // A visit moved earlier closes the link before its stored expiry.
      Date.parse(toInstant(appointment.startsAt)) <= Date.parse(now) ||
      !["booked", "confirmed", "arrived"].includes(appointment.status)
    ) {
      throw new AppError("VALIDATION_ERROR")
    }
    return { form, appointment, now }
  }

  return {
    async issue(
      scope: TenantContext,
      appointmentId: Id,
    ): Promise<PrevisitLink> {
      const nowDate = clock()
      const now = nowDate.toISOString()
      const appointment = await findFormAppointment(scope, appointmentId)
      if (appointment === undefined) throw new AppError("NOT_FOUND")
      const startsMs = Date.parse(toInstant(appointment.startsAt))
      if (
        (appointment.status !== "booked" &&
          appointment.status !== "confirmed") ||
        startsMs <= nowDate.getTime()
      ) {
        throw new AppError("CONFLICT")
      }
      const current = await findLatestForm(scope, appointmentId)
      // An unreviewed submission is never thrown away by a new link.
      if (current?.status === "submitted") throw new AppError("CONFLICT")

      const id = newId()
      const token = `${scope.clinicId}.${randomBytes(32).toString("base64url")}`
      const expiresAt = new Date(
        Math.min(startsMs, nowDate.getTime() + PREVISIT_LINK_MAX_MS),
      ).toISOString()
      await revokeIssued(scope, appointmentId, now)
      try {
        await insertForm(scope, {
          id,
          appointmentId,
          patientId: appointment.patientId,
          tokenDigest: digestOf(token),
          expiresAt,
          createdBy: scope.userId,
          now,
        })
      } catch (error) {
        if (isOpenFormConflict(error)) throw new AppError("CONFLICT")
        throw error
      }
      await insertLinkAudit(scope, {
        id: newId(),
        actorId: scope.userId,
        entity: "previsit_form",
        entityId: id,
        action: "create",
        diffJson: {},
        createdAt: now,
      })
      return { id, token, expiresAt }
    },

    view(database: Database, token: string): Promise<PrevisitView> {
      return withLinkClinic(database, token, async (scope) => {
        const { form, appointment } = await openForm(scope, token)
        // Nothing about the patient: a forwarded link must not leak the file.
        return {
          clinicName: scope.clinicName,
          appointmentStartsAt: toInstant(appointment.startsAt),
          expiresAt: toInstant(form.expiresAt),
        }
      })
    },

    submit(
      database: Database,
      input: z.output<typeof previsitSubmitRequestSchema>,
    ): Promise<{ status: "submitted" }> {
      return withLinkClinic(database, input.token, async (scope) => {
        const { form, now } = await openForm(scope, input.token)
        await markSubmitted(scope, form.id, input.answers, now)
        await insertLinkAudit(scope, {
          id: newId(),
          actorId: null,
          entity: "previsit_form",
          entityId: form.id,
          action: "update",
          diffJson: { fields: ["answers"] },
          createdAt: now,
        })
        return { status: "submitted" as const }
      })
    },

    async read(scope: TenantContext, appointmentId: Id): Promise<PrevisitForm> {
      const row = await findLatestForm(scope, appointmentId)
      if (row === undefined) throw new AppError("NOT_FOUND")
      const medical =
        row.answers !== null && hasPermission(scope.role, "medical:read")
      if (medical) {
        await recordMedicalAccess(
          scope,
          row.patientId,
          "previsit_form",
          clock,
          newId,
        )
      }
      return toForm(row, medical)
    },

    async pending(scope: TenantContext, page: number, pageSize: number) {
      const { rows, total } = await listSubmittedForms(scope, page, pageSize)
      // The queue never carries medical text; open one form to read it.
      return {
        data: rows.map((row) => toForm(row, false)),
        page,
        pageSize,
        total,
      }
    },

    async review(
      scope: TenantContext,
      formId: Id,
      input: PrevisitReview,
    ): Promise<PrevisitForm> {
      const now = clock().toISOString()
      const form = await lockFormById(scope, formId)
      if (form === undefined) throw new AppError("NOT_FOUND")
      if (form.status !== "submitted") throw new AppError("CONFLICT")
      const status = input.decision === "accept" ? "accepted" : "rejected"
      if (input.decision === "accept") {
        const { details } = previsitAnswersSchema.parse(form.answers)
        const patch = Object.fromEntries(
          input.fields
            .filter((field) => details[field] !== undefined)
            .map((field) => [field, details[field]]),
        )
        if (Object.keys(patch).length > 0) {
          // The patients service validates, normalizes and audits the change.
          await patients.patch(scope, form.patientId, patch)
        }
      }
      await markReviewed(scope, formId, status, scope.userId, now)
      await insertLinkAudit(scope, {
        id: newId(),
        actorId: scope.userId,
        entity: "previsit_form",
        entityId: formId,
        action: "status_change",
        diffJson: { fromStatus: "submitted", toStatus: status },
        createdAt: now,
      })
      return toForm(
        { ...form, status, reviewedAt: now, reviewedBy: scope.userId },
        false,
      )
    },
  }
}
