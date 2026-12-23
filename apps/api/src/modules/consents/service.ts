import type { Id } from "@clinic-os/shared/base"
import { cairoDate } from "@clinic-os/shared/free-slots"
import type {
  Consent,
  ConsentCreate,
  ConsentList,
} from "@clinic-os/shared/patient-records"
import { AppError } from "../../lib/http.ts"
import type { TenantContext } from "../../lib/tenancy.ts"
import { recordMedicalAccess } from "../medical-access/service.ts"
import {
  findConsent,
  insertConsent,
  insertConsentAudit,
  listConsents,
  lockActivePatient,
} from "./repo.ts"

const ADULT_AGE_YEARS = 18

export interface ConsentsServiceDeps {
  readonly clock: () => Date
  readonly newId: () => Id
}

export interface ConsentsService {
  list(
    scope: TenantContext,
    patientId: Id,
    page: number,
    pageSize: number,
  ): Promise<ConsentList>
  get(scope: TenantContext, patientId: Id, consentId: Id): Promise<Consent>
  create(
    scope: TenantContext,
    patientId: Id,
    input: ConsentCreate,
  ): Promise<Consent>
}

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
}

// A February 29 birthday reaches its anniversary on March 1 in non-leap years.
function anniversary(birthDate: string, year: number): string {
  const month = birthDate.slice(5, 7)
  const day = birthDate.slice(8, 10)
  const yearText = String(year).padStart(4, "0")
  if (month === "02" && day === "29" && !isLeapYear(year)) {
    return `${yearText}-03-01`
  }
  return `${yearText}-${month}-${day}`
}

// Compares Cairo calendar dates as YYYY-MM-DD strings.
function isMinor(birthDate: string, today: string): boolean {
  const eighteenth = anniversary(
    birthDate,
    Number(birthDate.slice(0, 4)) + ADULT_AGE_YEARS,
  )
  return today < eighteenth
}

export function createConsentsService(
  deps: ConsentsServiceDeps,
): ConsentsService {
  return {
    async list(scope, patientId, page, pageSize) {
      const result = await listConsents(scope, patientId, page, pageSize)
      // Throws NOT_FOUND for a missing patient, so an empty page is never recorded for one.
      await recordMedicalAccess(
        scope,
        patientId,
        "consent",
        deps.clock,
        deps.newId,
      )
      return {
        data: result.rows,
        page,
        pageSize,
        total: result.total,
      }
    },

    async get(scope, patientId, consentId) {
      const found = await findConsent(scope, patientId, consentId)
      if (found === undefined) {
        throw new AppError("NOT_FOUND")
      }
      await recordMedicalAccess(
        scope,
        patientId,
        "consent",
        deps.clock,
        deps.newId,
      )
      return found
    },

    async create(scope, patientId, input) {
      const now = deps.clock()
      const today = cairoDate(now.toISOString())
      const patient = await lockActivePatient(scope, patientId)
      if (patient === undefined) {
        throw new AppError("NOT_FOUND")
      }
      if (patient.birthDate === null) {
        throw new AppError("VALIDATION_ERROR", [
          { path: "body.guardianName", code: "birth_date_required" },
        ])
      }
      if (patient.birthDate > today) {
        throw new AppError("VALIDATION_ERROR", [
          { path: "body.birthDate", code: "future" },
        ])
      }

      let signedBy: string
      let guardianName: string | null
      if (isMinor(patient.birthDate, today)) {
        if (input.guardianName === null) {
          throw new AppError("VALIDATION_ERROR", [
            { path: "body.guardianName", code: "required" },
          ])
        }
        guardianName = input.guardianName
        signedBy = input.guardianName
      } else {
        if (input.guardianName !== null) {
          throw new AppError("VALIDATION_ERROR", [
            { path: "body.guardianName", code: "forbidden" },
          ])
        }
        guardianName = null
        signedBy = patient.fullName
      }

      const instant = now.toISOString()
      const id = deps.newId()
      // Consent and audit share one transaction: a failed audit insert rolls back the consent.
      await insertConsent(scope, {
        id,
        patientId,
        items: input.items,
        signedBy,
        guardianName,
        signedAt: instant,
      })
      await insertConsentAudit(scope, {
        id: deps.newId(),
        entityId: id,
        createdAt: instant,
      })
      const created = await findConsent(scope, patientId, id)
      if (created === undefined) {
        throw new AppError("INTERNAL_ERROR")
      }
      return created
    },
  }
}
