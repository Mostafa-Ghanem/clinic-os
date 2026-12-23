import type { Id } from "@clinic-os/shared/base"
import type { Hono } from "hono"
import { v7 as uuidv7 } from "uuid"
import type { HttpEnv } from "../lib/http.ts"
import type { BookingPorts } from "../modules/booking/booking-service.ts"
import {
  createFakeDepositPort,
  FAKE_DEPOSIT_PROVIDER,
} from "../modules/booking/deposits.ts"
import type { ManagePorts } from "../modules/booking/manage.ts"
import {
  type BookingSetup,
  mountBookingRoutes,
} from "../modules/booking/routes.ts"
import type { PublishedClinicContext } from "../modules/booking/scope.ts"
import { createFakeSettlementService } from "../modules/booking/settlement.ts"
import {
  type CallbackRoutesSetup,
  registerMessageCallbackRoutes,
} from "../modules/messaging/callback-routes.ts"
import { outboxRepository } from "../modules/messaging/outbox-repo.ts"
import { reconcileAppointment } from "../modules/messaging/outbox-service.ts"
import { preferencesRepository } from "../modules/messaging/preferences-repo.ts"
import { scanRepository } from "../modules/messaging/scan-repo.ts"

export interface BookingLaneDependencies {
  readonly booking?: BookingSetup
  readonly callbacks?: CallbackRoutesSetup
}

export interface BookingAdapterOptions {
  readonly syntheticMode: boolean
  readonly depositEnabled?: boolean
  readonly clock?: () => Date
  readonly newId?: () => Id
}

export interface BookingRuntimeAdapters {
  readonly bookingPorts: BookingPorts
  readonly managePorts: ManagePorts
  readonly reconcile: (
    scope: PublishedClinicContext,
    appointmentId: Id,
    now: string,
  ) => Promise<void>
  readonly settlement?: ReturnType<typeof createFakeSettlementService>
}

export function createClinicOutboxReconciler(
  options: { readonly newId?: () => Id } = {},
) {
  const newId = options.newId ?? uuidv7

  return async (
    scope: PublishedClinicContext,
    appointmentId: Id,
    now: string,
    newlyConfirmed = false,
  ): Promise<void> => {
    const settings = await scanRepository.readClinicMessagingSettings(scope)
    if (settings === undefined) return
    await reconcileAppointment(
      scope,
      { appointmentId, now, settings, newlyConfirmed },
      {
        repository: outboxRepository,
        getPreference: preferencesRepository.read,
        newId,
      },
    )
  }
}

export function createBookingRuntimeAdapters(
  options: BookingAdapterOptions,
): BookingRuntimeAdapters {
  const newId = options.newId ?? uuidv7
  const reconcileWithFlag = createClinicOutboxReconciler({ newId })
  const reconcile = (
    scope: PublishedClinicContext,
    appointmentId: Id,
    now: string,
  ) => reconcileWithFlag(scope, appointmentId, now, false)
  const confirm = (
    scope: PublishedClinicContext,
    appointmentId: Id,
    now: string,
  ) => reconcileWithFlag(scope, appointmentId, now, true)

  if (!options.syntheticMode) {
    return {
      reconcile,
      bookingPorts: { reconcile, confirm },
      managePorts: { reconcile },
    }
  }

  const depositPort = createFakeDepositPort({
    capability: {
      enabled: options.depositEnabled ?? true,
      provider: FAKE_DEPOSIT_PROVIDER,
    },
    newId,
  })
  const settlement = createFakeSettlementService({
    ...(options.clock === undefined ? {} : { clock: options.clock }),
    newId,
    reconcile,
  })

  return {
    reconcile,
    bookingPorts: {
      reserveDeposit: depositPort.reserveDeposit,
      reconcile,
      confirm,
    },
    managePorts: {
      depositStatus: depositPort.depositStatus,
      cancelPendingDeposit: depositPort.cancelPendingDeposit,
      reconcile,
    },
    settlement,
  }
}

export function registerBooking(
  app: Hono<HttpEnv>,
  deps: BookingLaneDependencies,
): void {
  if (deps.booking !== undefined) {
    mountBookingRoutes(app, deps.booking)
  }
  if (deps.callbacks !== undefined) {
    registerMessageCallbackRoutes(app, deps.callbacks)
  }
}
