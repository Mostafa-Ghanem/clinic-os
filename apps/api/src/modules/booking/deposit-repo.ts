import { bookingDeposits } from "@clinic-os/db/schema/booking-deposits"
import { clinics } from "@clinic-os/db/schema/locations"
import type { Id, Instant } from "@clinic-os/shared/base"
import { and, desc, eq, isNull } from "drizzle-orm"
import type { PublishedClinicContext } from "./scope.ts"

export interface DepositRow {
  readonly id: Id
  readonly appointmentId: Id
  readonly paymentId: Id | null
  readonly provider: string
  readonly providerReference: string | null
  readonly idempotencyKey: string
  readonly amountPiastres: number
  readonly status: "pending" | "paid" | "failed" | "cancelled"
  readonly processedAt: string | null
}

const depositColumns = {
  id: bookingDeposits.id,
  appointmentId: bookingDeposits.appointmentId,
  paymentId: bookingDeposits.paymentId,
  provider: bookingDeposits.provider,
  providerReference: bookingDeposits.providerReference,
  idempotencyKey: bookingDeposits.idempotencyKey,
  amountPiastres: bookingDeposits.amountPiastres,
  status: bookingDeposits.status,
  processedAt: bookingDeposits.processedAt,
}

export async function getClinicDepositPiastres(
  scope: PublishedClinicContext,
): Promise<number | undefined> {
  const [row] = await scope.orm
    .select({ depositPiastres: clinics.depositPiastres })
    .from(clinics)
    .where(and(eq(clinics.id, scope.clinicId), isNull(clinics.deletedAt)))
    .limit(1)
  return row?.depositPiastres
}

export async function findDepositByAppointment(
  scope: PublishedClinicContext,
  appointmentId: Id,
): Promise<DepositRow | undefined> {
  const [row] = await scope.orm
    .select(depositColumns)
    .from(bookingDeposits)
    .where(
      and(
        eq(bookingDeposits.clinicId, scope.clinicId),
        eq(bookingDeposits.appointmentId, appointmentId),
        isNull(bookingDeposits.deletedAt),
      ),
    )
    .orderBy(desc(bookingDeposits.createdAt), desc(bookingDeposits.id))
    .limit(1)
  return row
}

export async function findDepositByIdempotencyKey(
  scope: PublishedClinicContext,
  idempotencyKey: string,
): Promise<DepositRow | undefined> {
  const [row] = await scope.orm
    .select(depositColumns)
    .from(bookingDeposits)
    .where(
      and(
        eq(bookingDeposits.clinicId, scope.clinicId),
        eq(bookingDeposits.idempotencyKey, idempotencyKey),
        isNull(bookingDeposits.deletedAt),
      ),
    )
    .limit(1)
  return row
}

export async function insertPendingDeposit(
  scope: PublishedClinicContext,
  input: {
    readonly id: Id
    readonly appointmentId: Id
    readonly provider: string
    readonly providerReference: string
    readonly idempotencyKey: string
    readonly amountPiastres: number
    readonly now: Instant
  },
): Promise<DepositRow> {
  const [row] = await scope.orm
    .insert(bookingDeposits)
    .values({
      id: input.id,
      clinicId: scope.clinicId,
      appointmentId: input.appointmentId,
      paymentId: null,
      provider: input.provider,
      providerReference: input.providerReference,
      idempotencyKey: input.idempotencyKey,
      amountPiastres: input.amountPiastres,
      status: "pending",
      processedAt: null,
      createdAt: input.now,
      updatedAt: input.now,
    })
    .returning(depositColumns)
  if (!row) throw new Error("Failed to insert pending booking deposit")
  return row
}

export async function cancelPendingDepositRow(
  scope: PublishedClinicContext,
  appointmentId: Id,
  now: Instant,
): Promise<boolean> {
  const rows = await scope.orm
    .update(bookingDeposits)
    .set({ status: "cancelled", updatedAt: now })
    .where(
      and(
        eq(bookingDeposits.clinicId, scope.clinicId),
        eq(bookingDeposits.appointmentId, appointmentId),
        eq(bookingDeposits.status, "pending"),
        isNull(bookingDeposits.deletedAt),
      ),
    )
    .returning({ id: bookingDeposits.id })
  return rows.length === 1
}
