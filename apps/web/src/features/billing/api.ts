import type { ClinicProfile } from "@clinic-os/shared/administration"
import { clinicProfileSchema } from "@clinic-os/shared/administration"
import type {
  BillingPatientList,
  Cashbox,
  ChargeCreate,
  ChargeDto,
  Ledger,
  PaymentCreate,
  PaymentDto,
  Receipt,
} from "@clinic-os/shared/billing"
import {
  billingPatientListSchema,
  cashboxSchema,
  chargeDtoSchema,
  ledgerSchema,
  paymentDtoSchema,
  receiptSchema,
  refundDtoSchema,
  voidDtoSchema,
} from "@clinic-os/shared/billing"
import type { ServiceList } from "@clinic-os/shared/services"
import { apiRequest, type ResponseSchema } from "../../lib/client.ts"
import { getServices } from "../services/api.ts"

// The refund and void DTOs have no exported type; derive them from their schemas.
export type RefundDto = ReturnType<typeof refundDtoSchema.parse>
export type VoidDto = ReturnType<typeof voidDtoSchema.parse>

export type RefundInput = {
  readonly amountPiastres: number
  readonly reason: string
  readonly cashboxId: string | null
  readonly requestKey: string
}

export type VoidInput = {
  readonly reason: string
  readonly requestKey: string
}

const clinicPath = (clinicId: string) =>
  `/v1/clinics/${encodeURIComponent(clinicId)}`

const patientPath = (clinicId: string, patientId: string) =>
  `${clinicPath(clinicId)}/patients/${encodeURIComponent(patientId)}`

// Every single-object response is {data}; this unwraps and checks the shape.
function dataEnvelope<T>(schema: ResponseSchema<T>): ResponseSchema<T> {
  return {
    parse(input: unknown): T {
      if (
        typeof input !== "object" ||
        input === null ||
        Object.keys(input).length !== 1 ||
        !("data" in input)
      ) {
        throw new TypeError("Invalid billing envelope")
      }
      return schema.parse(input.data)
    },
  }
}

// The open-drawer lookup answers {data: Cashbox | null}.
const nullableCashboxEnvelope: ResponseSchema<Cashbox | null> = {
  parse(input: unknown): Cashbox | null {
    if (
      typeof input !== "object" ||
      input === null ||
      Object.keys(input).length !== 1 ||
      !("data" in input)
    ) {
      throw new TypeError("Invalid cashbox envelope")
    }
    return input.data === null ? null : cashboxSchema.parse(input.data)
  },
}

export function getProfile(
  clinicId: string,
  signal?: AbortSignal,
): Promise<ClinicProfile> {
  return apiRequest(
    `${clinicPath(clinicId)}/profile`,
    dataEnvelope(clinicProfileSchema),
    { signal },
  )
}

// Active services for the charge form; the first page is enough for the picker.
export function getChargeServices(
  clinicId: string,
  signal?: AbortSignal,
): Promise<ServiceList> {
  return getServices(clinicId, 1, signal)
}

export function getLedger(
  clinicId: string,
  patientId: string,
  page: number,
  signal?: AbortSignal,
): Promise<Ledger> {
  const query = new URLSearchParams({ page: String(page) })
  return apiRequest(
    `${patientPath(clinicId, patientId)}/billing?${query.toString()}`,
    dataEnvelope(ledgerSchema),
    { signal },
  )
}

export function getReceipt(
  clinicId: string,
  patientId: string,
  paymentId: string,
  signal?: AbortSignal,
): Promise<Receipt> {
  return apiRequest(
    `${patientPath(clinicId, patientId)}/payments/${encodeURIComponent(paymentId)}/receipt`,
    dataEnvelope(receiptSchema),
    { signal },
  )
}

export function createCharge(
  clinicId: string,
  patientId: string,
  body: ChargeCreate,
): Promise<ChargeDto> {
  return apiRequest(
    `${patientPath(clinicId, patientId)}/charges`,
    dataEnvelope(chargeDtoSchema),
    { method: "POST", body },
  )
}

export function createPayment(
  clinicId: string,
  patientId: string,
  body: PaymentCreate,
): Promise<PaymentDto> {
  return apiRequest(
    `${patientPath(clinicId, patientId)}/payments`,
    dataEnvelope(paymentDtoSchema),
    { method: "POST", body },
  )
}

// The refund method always follows the original payment; the box is only
// sent for cash, where it is the refund actor's own open drawer.
export function refundPayment(
  clinicId: string,
  patientId: string,
  paymentId: string,
  body: RefundInput,
): Promise<RefundDto> {
  return apiRequest(
    `${patientPath(clinicId, patientId)}/payments/${encodeURIComponent(paymentId)}/refunds`,
    dataEnvelope(refundDtoSchema),
    { method: "POST", body },
  )
}

export function voidCharge(
  clinicId: string,
  patientId: string,
  chargeId: string,
  body: VoidInput,
): Promise<VoidDto> {
  return apiRequest(
    `${patientPath(clinicId, patientId)}/charges/${encodeURIComponent(chargeId)}/voids`,
    dataEnvelope(voidDtoSchema),
    { method: "POST", body },
  )
}

export function getOpenCashbox(
  clinicId: string,
  branchId: string,
  signal?: AbortSignal,
): Promise<Cashbox | null> {
  const query = new URLSearchParams({ branchId })
  return apiRequest(
    `${clinicPath(clinicId)}/cashboxes/open?${query.toString()}`,
    nullableCashboxEnvelope,
    { signal },
  )
}

export function searchBillingPatients(
  clinicId: string,
  q: string,
  signal?: AbortSignal,
): Promise<BillingPatientList> {
  const query = new URLSearchParams({ q, page: "1", pageSize: "20" })
  return apiRequest(
    `${clinicPath(clinicId)}/billing/patients?${query.toString()}`,
    billingPatientListSchema,
    { signal },
  )
}
