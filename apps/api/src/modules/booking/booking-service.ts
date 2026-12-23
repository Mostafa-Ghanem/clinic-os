import type { Database } from "@clinic-os/db/db"
import {
  type PublicBookingReceipt,
  type PublicBookingRequest,
  publicBookingRequestSchema,
} from "@clinic-os/shared/booking"
import { cairoDate } from "@clinic-os/shared/free-slots"
import { v7 as uuidv7 } from "uuid"
import { AppError, parseInput } from "../../lib/http.ts"
import {
  appendSystemAudit,
  appendSystemEvent,
} from "../appointments/mutation-repo.ts"
import { insertAppointment } from "../appointments/repo.ts"
import { generateBookingCode } from "../appointments/service.ts"
import { lockAndRequirePublicSlot } from "./catalog-service.ts"
import { verifyAndConsume } from "./challenge-service.ts"
import {
  bookingPolicy,
  flagPhoneMatches,
  insertOnlinePatient,
  recordReminderPreference,
} from "./patient-repo.ts"
import { type PublishedClinicContext, withPublished } from "./scope.ts"
import { issueManageToken } from "./tokens.ts"

export interface BookingPorts {
  readonly reserveDeposit?: (
    scope: PublishedClinicContext,
    appointmentId: string,
    amountPiastres: number,
    now: string,
  ) => Promise<void>
  readonly reconcile?: (
    scope: PublishedClinicContext,
    appointmentId: string,
    now: string,
  ) => Promise<void>
  readonly confirm?: (
    scope: PublishedClinicContext,
    appointmentId: string,
    now: string,
  ) => Promise<void>
}

export interface BookingServiceOptions {
  readonly clock?: () => Date
  readonly newId?: () => string
  readonly bookingCode?: () => string
  readonly ports?: BookingPorts
}

function conflictOutsideTransaction(error: unknown): never {
  let current: unknown = error
  while (typeof current === "object" && current !== null) {
    const record = current as {
      code?: unknown
      constraint?: unknown
      cause?: unknown
    }
    if (
      (record.code === "23P01" &&
        [
          "appointments_provider_time_excl",
          "appointments_room_time_excl",
        ].includes(String(record.constraint))) ||
      (record.code === "23505" &&
        record.constraint === "appointments_clinic_id_booking_code_key")
    )
      throw new AppError("CONFLICT")
    current = record.cause
  }
  throw error
}

export function createBookingService(options: BookingServiceOptions = {}) {
  const clock = options.clock ?? (() => new Date())
  const newId = options.newId ?? uuidv7
  const bookingCode = options.bookingCode ?? generateBookingCode
  const ports = options.ports ?? {}
  return async (
    database: Database,
    slug: string,
    raw: PublicBookingRequest,
    otpSecret: Buffer,
  ): Promise<PublicBookingReceipt> => {
    const input = parseInput(publicBookingRequestSchema, raw, "body")
    const now = clock().toISOString()
    if (Date.parse(input.startsAt) <= Date.parse(now))
      throw new AppError("VALIDATION_ERROR")
    try {
      const result = await withPublished(database, slug, async (scope) => {
        const verified = await verifyAndConsume(scope, input, now, otpSecret)
        if (!verified.ok) return null
        const policy = await bookingPolicy(scope)
        if (!policy) throw new AppError("NOT_FOUND")
        const slot = await lockAndRequirePublicSlot(
          scope,
          {
            date: cairoDate(input.startsAt),
            branchId: input.branchId,
            providerId: input.providerId,
            serviceId: input.serviceId,
          },
          input.startsAt,
          now,
        )
        const patientId = newId()
        const appointmentId = newId()
        const code = bookingCode()
        const status: "confirmed" | "booked" =
          policy.bookingMode === "instant" && policy.depositPiastres === 0
            ? "confirmed"
            : "booked"
        await insertOnlinePatient(scope, {
          id: patientId,
          fullName: input.fullName,
          phoneE164: input.phoneE164,
          now,
        })
        await insertAppointment(scope, {
          id: appointmentId,
          patientId,
          branchId: input.branchId,
          providerId: input.providerId,
          serviceId: input.serviceId,
          roomId: null,
          startsAt: slot.startsAt,
          endsAt: slot.endsAt,
          status,
          source: "online",
          bookingCode: code,
          notes: null,
          createdAt: now,
          updatedAt: now,
        })
        // Flag any existing patient rows sharing this phone for reception review.
        // Never auto-link or reveal the match in the public receipt.
        await flagPhoneMatches(scope, {
          appointmentId,
          newPatientId: patientId,
          phoneE164: input.phoneE164,
          now,
          newId,
        })
        if (policy.depositPiastres > 0) {
          if (!ports.reserveDeposit) throw new AppError("INTERNAL_ERROR")
          await ports.reserveDeposit(
            scope,
            appointmentId,
            policy.depositPiastres,
            now,
          )
        }
        await appendSystemEvent(scope, {
          id: newId(),
          appointmentId,
          fromStatus: null,
          toStatus: status,
          at: now,
        })
        await appendSystemAudit(scope, {
          id: newId(),
          entityId: appointmentId,
          action: "create",
          diffJson: { source: "online" },
          createdAt: now,
        })
        await recordReminderPreference(scope, {
          id: newId(),
          phoneE164: input.phoneE164,
          optedIn: input.reminderOptIn,
          now,
        })
        const token = await issueManageToken(
          scope,
          appointmentId,
          slot.startsAt,
          now,
          undefined,
          newId,
        )
        await ports.reconcile?.(scope, appointmentId, now)
        if (status === "confirmed")
          await ports.confirm?.(scope, appointmentId, now)
        return {
          bookingCode: code,
          startsAt: slot.startsAt,
          endsAt: slot.endsAt,
          status,
          depositStatus:
            policy.depositPiastres > 0
              ? ("pending" as const)
              : ("none" as const),
          manageToken: token,
        }
      })
      // One answer for every failed check, so it never tells which part failed.
      if (!result)
        throw new AppError("VALIDATION_ERROR", [
          { path: "body.code", code: "invalid_code" },
        ])
      return result
    } catch (error) {
      conflictOutsideTransaction(error)
    }
  }
}
