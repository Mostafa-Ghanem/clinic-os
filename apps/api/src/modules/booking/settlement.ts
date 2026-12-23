import { randomBytes } from "node:crypto"
import type { Database } from "@clinic-os/db/db"
import type { Id, Instant } from "@clinic-os/shared/base"
import { v7 as uuidv7 } from "uuid"
import { AppError } from "../../lib/http.ts"
import {
  appendSystemAudit,
  appendSystemEvent,
  updateAppointment,
} from "../appointments/mutation-repo.ts"
import { offerCancelledAppointment } from "../waitlist/offers.ts"
import { FAKE_DEPOSIT_PROVIDER } from "./deposits.ts"
import type { PublishedClinicContext } from "./scope.ts"
import {
  insertDepositCardPayment,
  lockForSettlement,
  markDepositFailed,
  markDepositPaid,
  type SettlementContext,
} from "./settlement-repo.ts"

export interface VerifiedFakePaymentEvent {
  readonly verified: true
  readonly merchantClinicId: Id
  readonly provider: typeof FAKE_DEPOSIT_PROVIDER
  readonly providerReference: string
  readonly amountPiastres: number
  readonly currency: "EGP"
  readonly outcome: "paid" | "failed"
}

export interface SettlementResult {
  readonly outcome: "settled" | "failed" | "duplicate"
  readonly depositStatus: "paid" | "failed"
  readonly appointmentStatus: SettlementContext["appointmentStatus"]
  readonly paymentId: Id | null
  // The money is recorded, but the booking had moved on. Staff must decide what
  // to do with it; the audit entry of the appointment carries the same flag.
  readonly needsReview: boolean
}

/**
 * Provider-agnostic deposit settlement port. When a live payment provider is
 * chosen, verify its webhook signature, timestamp freshness, and event_id
 * deduplication (via callback_events) before calling settle().
 */
export interface PaymentSettlementPort {
  settle(
    database: Database,
    event: VerifiedFakePaymentEvent,
  ): Promise<SettlementResult>
}

export interface SettlementServiceOptions {
  readonly clock?: () => Date
  readonly newId?: () => Id
  readonly receiptNumber?: () => string
  readonly reconcile?: (
    scope: PublishedClinicContext,
    appointmentId: Id,
    now: Instant,
  ) => Promise<void>
}

export function generateDepositReceiptNumber(): string {
  return `R-${randomBytes(6).toString("hex").toUpperCase()}`
}

async function withMerchantScope<Result>(
  database: Database,
  merchantClinicId: Id,
  run: (scope: PublishedClinicContext) => Promise<Result>,
): Promise<Result> {
  return database.transaction(async (tx) => {
    await tx.setRole("clinic_app")
    await tx.setLocal("app.clinic_id", merchantClinicId)
    return run({ clinicId: merchantClinicId, orm: tx.orm })
  })
}

export function createFakeSettlementService(
  options: SettlementServiceOptions = {},
) {
  const clock = options.clock ?? (() => new Date())
  const newId = options.newId ?? uuidv7
  const receiptNumber = options.receiptNumber ?? generateDepositReceiptNumber

  return async (
    database: Database,
    event: VerifiedFakePaymentEvent,
  ): Promise<SettlementResult> => {
    if (!event.verified || event.provider !== FAKE_DEPOSIT_PROVIDER) {
      throw new AppError("VALIDATION_ERROR")
    }
    if (
      event.currency !== "EGP" ||
      !Number.isSafeInteger(event.amountPiastres) ||
      event.amountPiastres <= 0
    ) {
      throw new AppError("VALIDATION_ERROR")
    }
    const now = clock().toISOString()

    return withMerchantScope(
      database,
      event.merchantClinicId,
      async (scope) => {
        const ctx = await lockForSettlement(
          scope,
          event.provider,
          event.providerReference,
        )
        if (!ctx) throw new AppError("NOT_FOUND")
        if (event.amountPiastres !== ctx.depositAmountPiastres) {
          throw new AppError("VALIDATION_ERROR")
        }
        if (ctx.depositStatus === "paid" && event.outcome === "paid") {
          return {
            outcome: "duplicate",
            depositStatus: "paid",
            appointmentStatus: ctx.appointmentStatus,
            paymentId: ctx.paymentId,
            needsReview: false,
          }
        }
        if (ctx.depositStatus === "failed" && event.outcome === "failed") {
          return {
            outcome: "duplicate",
            depositStatus: "failed",
            appointmentStatus: ctx.appointmentStatus,
            paymentId: null,
            needsReview: false,
          }
        }
        const conflict =
          ctx.depositStatus !== "pending" || ctx.appointmentStatus !== "booked"
        // A failure moves no money, so a conflicting one is still refused.
        if (conflict && event.outcome === "failed") {
          throw new AppError("CONFLICT")
        }

        if (event.outcome === "paid") {
          const paymentId = newId()
          const receiptNo = receiptNumber()
          await insertDepositCardPayment(scope, {
            id: paymentId,
            patientId: ctx.patientId,
            branchId: ctx.branchId,
            amountPiastres: ctx.depositAmountPiastres,
            reference: event.providerReference,
            receiptNo,
            createdAt: now,
          })
          await markDepositPaid(scope, ctx.depositId, paymentId, now)
          const confirms = !conflict && ctx.bookingMode === "instant"
          if (confirms) {
            await updateAppointment(
              scope,
              ctx.appointmentId,
              { status: "confirmed" },
              now,
            )
            await appendSystemEvent(scope, {
              id: newId(),
              appointmentId: ctx.appointmentId,
              fromStatus: "booked",
              toStatus: "confirmed",
              at: now,
            })
          }
          await appendSystemAudit(scope, {
            id: newId(),
            entityId: ctx.appointmentId,
            action: "status_change",
            diffJson: {
              source: "fake_deposit_settlement",
              outcome: "paid",
              amountPiastres: ctx.depositAmountPiastres,
              ...(conflict
                ? {
                    needsReview: true,
                    appointmentStatus: ctx.appointmentStatus,
                    previousDepositStatus: ctx.depositStatus,
                  }
                : {}),
            },
            createdAt: now,
          })
          if (!conflict)
            await options.reconcile?.(scope, ctx.appointmentId, now)
          return {
            outcome: "settled",
            depositStatus: "paid",
            appointmentStatus: confirms ? "confirmed" : ctx.appointmentStatus,
            paymentId,
            needsReview: conflict,
          }
        }

        await markDepositFailed(scope, ctx.depositId, now)
        await updateAppointment(
          scope,
          ctx.appointmentId,
          { status: "cancelled" },
          now,
        )
        await appendSystemEvent(scope, {
          id: newId(),
          appointmentId: ctx.appointmentId,
          fromStatus: "booked",
          toStatus: "cancelled",
          at: now,
        })
        await appendSystemAudit(scope, {
          id: newId(),
          entityId: ctx.appointmentId,
          action: "status_change",
          diffJson: { source: "fake_deposit_settlement", outcome: "failed" },
          createdAt: now,
        })
        await options.reconcile?.(scope, ctx.appointmentId, now)
        await offerCancelledAppointment(scope, ctx.appointmentId, now, newId)
        return {
          outcome: "failed",
          depositStatus: "failed",
          appointmentStatus: "cancelled",
          paymentId: null,
          needsReview: false,
        }
      },
    )
  }
}
