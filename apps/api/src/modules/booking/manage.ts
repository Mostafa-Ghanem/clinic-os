import type { Database } from "@clinic-os/db/db"
import {
  type PublicBookingReceipt,
  type PublicManageRequest,
  publicManageRequestSchema,
} from "@clinic-os/shared/booking"
import { cairoDate, freeSlots } from "@clinic-os/shared/free-slots"
import { v7 as uuidv7 } from "uuid"
import { AppError, parseInput } from "../../lib/http.ts"
import {
  appendSystemAudit,
  appendSystemEvent,
  updateAppointment,
} from "../appointments/mutation-repo.ts"
import { slotInputs } from "../appointments/repo.ts"
import { offerFreedSlot } from "../waitlist/offers.ts"
import { requireOnlineService } from "./catalog-repo.ts"
import { appointmentDepositPort } from "./deposits.ts"
import { bookingPolicy, stopOnlineReminders } from "./patient-repo.ts"
import { type PublishedClinicContext, withPublished } from "./scope.ts"
import {
  consumeManageToken,
  issueManageToken,
  resolveLockedManageToken,
} from "./tokens.ts"

export interface ManagePorts {
  readonly depositStatus?: (
    scope: PublishedClinicContext,
    appointmentId: string,
  ) => Promise<"none" | "pending" | "paid">
  readonly cancelPendingDeposit?: (
    scope: PublishedClinicContext,
    appointmentId: string,
    now: string,
  ) => Promise<void>
  readonly reconcile?: (
    scope: PublishedClinicContext,
    appointmentId: string,
    now: string,
  ) => Promise<void>
}

export function createManageService(
  options: {
    clock?: () => Date
    newId?: () => string
    ports?: ManagePorts
  } = {},
) {
  const clock = options.clock ?? (() => new Date())
  const newId = options.newId ?? uuidv7
  const ports = options.ports ?? {}
  // Without a payment provider the stored deposit still answers.
  const readDepositStatus =
    ports.depositStatus ??
    (async (scope: PublishedClinicContext, appointmentId: string) => {
      const state = await appointmentDepositPort.getState(scope, appointmentId)
      return state === "cancelled" ? "none" : state
    })
  const cancelPendingDeposit =
    ports.cancelPendingDeposit ?? appointmentDepositPort.cancelPending
  return async (
    database: Database,
    slug: string,
    raw: PublicManageRequest,
  ): Promise<PublicBookingReceipt> => {
    const input = parseInput(publicManageRequestSchema, raw, "body")
    const now = clock().toISOString()
    try {
      return await withPublished(database, slug, async (scope) => {
        const { tokenId, appointment } = await resolveLockedManageToken(
          scope,
          input.token,
          now,
        )
        if (
          appointment.status !== "booked" &&
          appointment.status !== "confirmed"
        )
          throw new AppError("VALIDATION_ERROR")
        if (!(await bookingPolicy(scope))) throw new AppError("NOT_FOUND")
        // The booking's own deposit decides, not the clinic's current setting.
        const depositStatus = await readDepositStatus(scope, appointment.id)
        if (
          (input.action === "cancel" || input.action === "reschedule") &&
          depositStatus === "paid"
        )
          throw new AppError("CONFLICT")
        let startsAt = appointment.startsAt
        let endsAt = appointment.endsAt
        let status: "booked" | "confirmed" | "cancelled" = appointment.status
        if (input.action === "reschedule") {
          if (Date.parse(input.startsAt) <= Date.parse(now))
            throw new AppError("VALIDATION_ERROR")
          await requireOnlineService(scope, appointment.serviceId)
          const inputs = await slotInputs(
            scope,
            {
              date: cairoDate(input.startsAt),
              branchId: appointment.branchId,
              providerId: appointment.providerId,
              serviceId: appointment.serviceId,
              excludeAppointmentId: appointment.id,
            },
            { lockProvider: true },
          )
          const slot = freeSlots({ ...inputs, now }).find(
            (row) => row.startsAt === input.startsAt,
          )
          if (!slot) throw new AppError("CONFLICT")
          startsAt = slot.startsAt
          endsAt = slot.endsAt
          await updateAppointment(
            scope,
            appointment.id,
            { startsAt, endsAt },
            now,
          )
          await appendSystemAudit(scope, {
            id: newId(),
            entityId: appointment.id,
            action: "update",
            diffJson: { source: "patient_reschedule", startsAt },
            createdAt: now,
          })
        } else if (input.action === "cancel") {
          status = "cancelled"
          await updateAppointment(scope, appointment.id, { status }, now)
          await appendSystemEvent(scope, {
            id: newId(),
            appointmentId: appointment.id,
            fromStatus: appointment.status,
            toStatus: status,
            at: now,
          })
          await appendSystemAudit(scope, {
            id: newId(),
            entityId: appointment.id,
            action: "status_change",
            diffJson: { source: "patient_cancel" },
            createdAt: now,
          })
          if (depositStatus === "pending") {
            await cancelPendingDeposit(scope, appointment.id, now)
          }
        } else if (input.action === "stop") {
          await stopOnlineReminders(scope, appointment.patientId, now)
          await appendSystemAudit(scope, {
            id: newId(),
            entityId: appointment.id,
            action: "update",
            diffJson: { source: "patient_stop" },
            createdAt: now,
          })
        } else {
          await appendSystemAudit(scope, {
            id: newId(),
            entityId: appointment.id,
            action: "update",
            diffJson: { source: "patient_acknowledgment" },
            createdAt: now,
          })
        }
        await consumeManageToken(scope, tokenId, now)
        const manageToken =
          status === "cancelled"
            ? null
            : await issueManageToken(
                scope,
                appointment.id,
                startsAt,
                now,
                undefined,
                newId,
              )
        await ports.reconcile?.(scope, appointment.id, now)
        if (input.action === "cancel" || input.action === "reschedule") {
          // The appointment as it was: that is the time now free.
          await offerFreedSlot(scope, appointment, now, newId)
        }
        return {
          bookingCode: appointment.bookingCode,
          startsAt,
          endsAt,
          status,
          depositStatus,
          manageToken,
        }
      })
    } catch (error) {
      let current: unknown = error
      while (typeof current === "object" && current !== null) {
        const record = current as {
          code?: unknown
          constraint?: unknown
          cause?: unknown
        }
        if (
          record.code === "23P01" &&
          record.constraint === "appointments_provider_time_excl"
        )
          throw new AppError("CONFLICT")
        current = record.cause
      }
      throw error
    }
  }
}
