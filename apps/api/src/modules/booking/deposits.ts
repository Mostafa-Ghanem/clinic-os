import { randomBytes } from "node:crypto"
import type { Id, Instant } from "@clinic-os/shared/base"
import { v7 as uuidv7 } from "uuid"
import { AppError } from "../../lib/http.ts"
import type { AppointmentDepositPort } from "../appointments/service.ts"
import {
  cancelPendingDepositRow,
  type DepositRow,
  findDepositByAppointment,
  findDepositByIdempotencyKey,
  getClinicDepositPiastres,
  insertPendingDeposit,
} from "./deposit-repo.ts"
import type { PublishedClinicContext } from "./scope.ts"

export const FAKE_DEPOSIT_PROVIDER = "fake" as const

export interface DepositCapability {
  readonly enabled: boolean
  readonly provider: string
}

export interface DepositReservationDto {
  readonly id: Id
  readonly appointmentId: Id
  readonly provider: typeof FAKE_DEPOSIT_PROVIDER
  readonly providerReference: string
  readonly amountPiastres: number
  readonly status: "pending"
}

export type ReserveDepositResult =
  { readonly status: "none" } | DepositReservationDto

export function generateFakeDepositReference(): string {
  return `fake_dep_${randomBytes(12).toString("hex")}`
}

function isUniqueViolation(error: unknown): boolean {
  let current: unknown = error
  while (typeof current === "object" && current !== null) {
    const record = current as { code?: unknown; cause?: unknown }
    if (record.code === "23505") return true
    current = record.cause
  }
  return false
}

function toPendingDto(row: DepositRow): DepositReservationDto {
  if (!row.providerReference || row.status !== "pending") {
    throw new AppError("CONFLICT")
  }
  return {
    id: row.id,
    appointmentId: row.appointmentId,
    provider: FAKE_DEPOSIT_PROVIDER,
    providerReference: row.providerReference,
    amountPiastres: row.amountPiastres,
    status: "pending",
  }
}

export function assertDepositAllowsChange(
  status: "none" | "pending" | "paid",
): void {
  if (status === "paid") throw new AppError("CONFLICT")
}

// What staff appointment changes must respect. It reads the stored deposit, so
// it needs no payment provider. The caller holds the appointment lock, which
// settlement also takes before it touches the deposit.
export const appointmentDepositPort: AppointmentDepositPort = {
  async getState(scope, appointmentId) {
    const row = await findDepositByAppointment(scope, appointmentId)
    if (row === undefined || row.status === "failed") return "none"
    return row.status
  },
  async cancelPending(scope, appointmentId, now) {
    await cancelPendingDepositRow(scope, appointmentId, now)
  },
}

export function createFakeDepositPort(options: {
  readonly capability: DepositCapability
  readonly newId?: () => Id
  readonly newReference?: () => string
}) {
  const newId = options.newId ?? uuidv7
  const newReference = options.newReference ?? generateFakeDepositReference

  async function reserve(
    scope: PublishedClinicContext,
    appointmentId: Id,
    requestedAmountPiastres: number,
    now: Instant,
    idempotencyKey = `dep:${appointmentId}`,
  ): Promise<ReserveDepositResult> {
    if (
      !Number.isSafeInteger(requestedAmountPiastres) ||
      requestedAmountPiastres < 0
    ) {
      throw new AppError("VALIDATION_ERROR")
    }
    if (requestedAmountPiastres === 0) return { status: "none" }
    if (
      !options.capability.enabled ||
      options.capability.provider !== FAKE_DEPOSIT_PROVIDER
    ) {
      throw new AppError("FORBIDDEN")
    }
    const serverAmount = await getClinicDepositPiastres(scope)
    if (
      serverAmount === undefined ||
      serverAmount <= 0 ||
      requestedAmountPiastres !== serverAmount
    ) {
      throw new AppError("VALIDATION_ERROR")
    }
    const existingByKey = await findDepositByIdempotencyKey(
      scope,
      idempotencyKey,
    )
    if (existingByKey) {
      if (existingByKey.appointmentId !== appointmentId) {
        throw new AppError("CONFLICT")
      }
      return toPendingDto(existingByKey)
    }
    try {
      const row = await insertPendingDeposit(scope, {
        id: newId(),
        appointmentId,
        provider: FAKE_DEPOSIT_PROVIDER,
        providerReference: newReference(),
        idempotencyKey,
        amountPiastres: serverAmount,
        now,
      })
      return toPendingDto(row)
    } catch (error) {
      if (isUniqueViolation(error)) throw new AppError("CONFLICT")
      throw error
    }
  }

  async function reserveDeposit(
    scope: PublishedClinicContext,
    appointmentId: Id,
    amountPiastres: number,
    now: Instant,
  ): Promise<void> {
    await reserve(scope, appointmentId, amountPiastres, now)
  }

  async function depositStatus(
    scope: PublishedClinicContext,
    appointmentId: Id,
  ): Promise<"none" | "pending" | "paid"> {
    const row = await findDepositByAppointment(scope, appointmentId)
    if (!row || row.status === "cancelled" || row.status === "failed") {
      return "none"
    }
    return row.status
  }

  async function cancelPendingDeposit(
    scope: PublishedClinicContext,
    appointmentId: Id,
    now: Instant,
  ): Promise<void> {
    const status = await depositStatus(scope, appointmentId)
    assertDepositAllowsChange(status)
    if (status === "pending") {
      await cancelPendingDepositRow(scope, appointmentId, now)
    }
  }

  return {
    reserve,
    reserveDeposit,
    depositStatus,
    cancelPendingDeposit,
    assertDepositAllowsChange,
  }
}
