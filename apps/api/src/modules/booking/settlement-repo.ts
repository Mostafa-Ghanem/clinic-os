import { payments } from "@clinic-os/db/schema/billing"
import { bookingDeposits } from "@clinic-os/db/schema/booking-deposits"
import { branches, clinics } from "@clinic-os/db/schema/locations"
import { patients } from "@clinic-os/db/schema/patients"
import { appointments } from "@clinic-os/db/schema/scheduling"
import type { Id, Instant } from "@clinic-os/shared/base"
import { and, eq, isNull, ne } from "drizzle-orm"
import type { PublishedClinicContext } from "./scope.ts"

export interface SettlementContext {
  readonly bookingMode: "instant" | "approval"
  readonly branchId: Id
  readonly appointmentId: Id
  readonly appointmentStatus:
    | "booked"
    | "confirmed"
    | "arrived"
    | "in_room"
    | "done"
    | "cancelled"
    | "no_show"
  readonly patientId: Id
  readonly depositId: Id
  readonly depositStatus: "pending" | "paid" | "failed" | "cancelled"
  readonly depositAmountPiastres: number
  readonly paymentId: Id | null
}

/**
 * Discovers the appointment for (clinicId, provider, providerReference),
 * then locks in strict order: branch -> appointment -> deposit -> patient.
 */
export async function lockForSettlement(
  scope: PublishedClinicContext,
  provider: string,
  providerReference: string,
): Promise<SettlementContext | undefined> {
  const [discovered] = await scope.orm
    .select({
      depositId: bookingDeposits.id,
      appointmentId: bookingDeposits.appointmentId,
      branchId: appointments.branchId,
      patientId: appointments.patientId,
      bookingMode: clinics.bookingMode,
    })
    .from(bookingDeposits)
    .innerJoin(
      appointments,
      and(
        eq(appointments.clinicId, bookingDeposits.clinicId),
        eq(appointments.id, bookingDeposits.appointmentId),
        isNull(appointments.deletedAt),
      ),
    )
    .innerJoin(
      clinics,
      and(eq(clinics.id, bookingDeposits.clinicId), isNull(clinics.deletedAt)),
    )
    .where(
      and(
        eq(bookingDeposits.clinicId, scope.clinicId),
        eq(bookingDeposits.provider, provider),
        eq(bookingDeposits.providerReference, providerReference),
        isNull(bookingDeposits.deletedAt),
      ),
    )
    .limit(1)
  if (!discovered) return undefined

  // 1. Branch lock
  const [branch] = await scope.orm
    .select({ id: branches.id })
    .from(branches)
    .where(
      and(
        eq(branches.clinicId, scope.clinicId),
        eq(branches.id, discovered.branchId),
        isNull(branches.deletedAt),
      ),
    )
    .limit(1)
    .for("no key update")
  if (!branch) return undefined

  // 2. Appointment lock
  const [appt] = await scope.orm
    .select({
      id: appointments.id,
      status: appointments.status,
      branchId: appointments.branchId,
      patientId: appointments.patientId,
    })
    .from(appointments)
    .where(
      and(
        eq(appointments.clinicId, scope.clinicId),
        eq(appointments.id, discovered.appointmentId),
        eq(appointments.branchId, discovered.branchId),
        isNull(appointments.deletedAt),
      ),
    )
    .limit(1)
    .for("update")
  if (!appt) return undefined

  // 3. Deposit lock
  const [dep] = await scope.orm
    .select({
      id: bookingDeposits.id,
      status: bookingDeposits.status,
      amountPiastres: bookingDeposits.amountPiastres,
      paymentId: bookingDeposits.paymentId,
    })
    .from(bookingDeposits)
    .where(
      and(
        eq(bookingDeposits.clinicId, scope.clinicId),
        eq(bookingDeposits.id, discovered.depositId),
        isNull(bookingDeposits.deletedAt),
      ),
    )
    .limit(1)
    .for("update")
  if (!dep) return undefined

  // 4. Patient lock
  const [patient] = await scope.orm
    .select({ id: patients.id })
    .from(patients)
    .where(
      and(
        eq(patients.clinicId, scope.clinicId),
        eq(patients.id, appt.patientId),
        isNull(patients.deletedAt),
      ),
    )
    .limit(1)
    .for("no key update")
  if (!patient) return undefined

  return {
    bookingMode: discovered.bookingMode,
    branchId: appt.branchId,
    appointmentId: appt.id,
    appointmentStatus: appt.status,
    patientId: patient.id,
    depositId: dep.id,
    depositStatus: dep.status,
    depositAmountPiastres: dep.amountPiastres,
    paymentId: dep.paymentId,
  }
}

export async function insertDepositCardPayment(
  scope: PublishedClinicContext,
  input: {
    readonly id: Id
    readonly patientId: Id
    readonly branchId: Id
    readonly amountPiastres: number
    readonly reference: string
    readonly receiptNo: string
    readonly createdAt: Instant
  },
): Promise<void> {
  await scope.orm.insert(payments).values({
    id: input.id,
    clinicId: scope.clinicId,
    patientId: input.patientId,
    branchId: input.branchId,
    chargeId: null,
    cashboxSessionId: null,
    amountPiastres: input.amountPiastres,
    method: "card",
    reference: input.reference,
    receivedBy: null,
    receiptNo: input.receiptNo,
    requestKey: null,
    createdAt: input.createdAt,
  })
}

// Captured money wins over a failed or cancelled deposit, but is stored once.
export async function markDepositPaid(
  scope: PublishedClinicContext,
  depositId: Id,
  paymentId: Id,
  now: Instant,
): Promise<void> {
  const rows = await scope.orm
    .update(bookingDeposits)
    .set({ status: "paid", paymentId, processedAt: now, updatedAt: now })
    .where(
      and(
        eq(bookingDeposits.clinicId, scope.clinicId),
        eq(bookingDeposits.id, depositId),
        ne(bookingDeposits.status, "paid"),
        isNull(bookingDeposits.deletedAt),
      ),
    )
    .returning({ id: bookingDeposits.id })
  if (rows.length !== 1) throw new Error("Failed to mark deposit paid")
}

export async function markDepositFailed(
  scope: PublishedClinicContext,
  depositId: Id,
  now: Instant,
): Promise<void> {
  const rows = await scope.orm
    .update(bookingDeposits)
    .set({ status: "failed", processedAt: now, updatedAt: now })
    .where(
      and(
        eq(bookingDeposits.clinicId, scope.clinicId),
        eq(bookingDeposits.id, depositId),
        eq(bookingDeposits.status, "pending"),
        isNull(bookingDeposits.deletedAt),
      ),
    )
    .returning({ id: bookingDeposits.id })
  if (rows.length !== 1) throw new Error("Failed to mark deposit failed")
}
