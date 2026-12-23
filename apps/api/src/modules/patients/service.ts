import type { Id } from "@clinic-os/shared/base"
import { cairoDate } from "@clinic-os/shared/free-slots"
import {
  normalizePatientName,
  type Patient,
  type PatientCreate,
  type PatientDuplicateMatch,
  type PatientDuplicates,
  type PatientDuplicatesRequest,
  type PatientList,
  type PatientPatch,
  type PatientQuery,
  patientDuplicatesSchema,
  patientListSchema,
  patientSchema,
} from "@clinic-os/shared/patients"
import { AppError } from "../../lib/http.ts"
import type { TenantContext } from "../../lib/tenancy.ts"
import {
  findDuplicates,
  findPatient,
  insertAudit,
  insertPatient,
  listPatients,
  lockPatient,
  type PatientColumns,
  type PatientSearch,
  updatePatient,
} from "./repo.ts"

export interface PatientsRepo {
  readonly findPatient: typeof findPatient
  readonly lockPatient: typeof lockPatient
  readonly listPatients: typeof listPatients
  readonly findDuplicates: typeof findDuplicates
  readonly insertPatient: typeof insertPatient
  readonly updatePatient: typeof updatePatient
  readonly insertAudit: typeof insertAudit
}

export interface PatientsServiceDeps {
  readonly clock: () => Date
  readonly newId: () => Id
  readonly repo?: PatientsRepo | undefined
}

export interface PatientsService {
  list(scope: TenantContext, query: PatientQuery): Promise<PatientList>
  get(scope: TenantContext, id: Id): Promise<Patient>
  create(scope: TenantContext, input: PatientCreate): Promise<Patient>
  patch(scope: TenantContext, id: Id, input: PatientPatch): Promise<Patient>
  duplicates(
    scope: TenantContext,
    input: PatientDuplicatesRequest,
  ): Promise<PatientDuplicates["data"]>
}

const DEFAULT_REPO: PatientsRepo = {
  findPatient,
  lockPatient,
  listPatients,
  findDuplicates,
  insertPatient,
  updatePatient,
  insertAudit,
}

const PUBLIC_FIELDS = [
  "fullName",
  "sex",
  "birthDate",
  "phoneE164",
  "nationalId",
  "address",
  "bloodGroup",
  "emergencyContact",
] as const

type PublicField = (typeof PUBLIC_FIELDS)[number]
type PublicShape = Pick<Patient, PublicField>

const DUPLICATE_ROW_LIMIT = 10
const NATIONAL_ID_CONSTRAINT = "patients_national_id_uq"

function isNationalIdConflict(error: unknown): boolean {
  const visited = new Set<unknown>()
  let current: unknown = error
  while (
    typeof current === "object" &&
    current !== null &&
    !visited.has(current)
  ) {
    visited.add(current)
    const code = "code" in current ? current.code : undefined
    const constraint =
      "constraint" in current
        ? current.constraint
        : "constraint_name" in current
          ? current.constraint_name
          : undefined
    if (code === "23505" && constraint === NATIONAL_ID_CONSTRAINT) {
      return true
    }
    current = "cause" in current ? current.cause : undefined
  }
  return false
}

// Only the national ID uniqueness rule maps to 409; other database errors pass through.
export function mapPatientDbError(error: unknown): unknown {
  if (isNationalIdConflict(error)) {
    return new AppError("CONFLICT")
  }
  return error
}

function toAsciiDigits(value: string): string {
  return value.replace(/[\u0660-\u0669\u06F0-\u06F9]/gu, (digit) => {
    const code = digit.codePointAt(0) ?? 0
    const base = code >= 0x06f0 ? 0x06f0 : 0x0660
    return String(code - base)
  })
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/gu, (char) => `\\${char}`)
}

// Mobile and national-ID shapes are exact matches; anything else is a name prefix.
export function planPatientSearch(q: string | undefined): PatientSearch {
  if (q === undefined) return { kind: "all" }
  const ascii = toAsciiDigits(q.trim())
  if (/^\+20(?:10|11|12|15)[0-9]{8}$/u.test(ascii)) {
    return { kind: "phone", value: ascii }
  }
  if (/^01[0125][0-9]{8}$/u.test(ascii)) {
    return { kind: "phone", value: `+20${ascii.slice(1)}` }
  }
  if (/^[0-9]{14}$/u.test(ascii)) {
    return { kind: "nationalId", value: ascii }
  }
  const normalized = normalizePatientName(ascii)
  if (normalized.length === 0) return { kind: "none" }
  return { kind: "name", pattern: `${escapeLike(normalized)}%` }
}

function toColumns(input: PublicShape): PatientColumns {
  return {
    fullName: input.fullName,
    fullNameNormalized: normalizePatientName(input.fullName),
    sex: input.sex,
    birthDate: input.birthDate,
    phoneE164: input.phoneE164,
    nationalId: input.nationalId,
    address: input.address,
    bloodGroup: input.bloodGroup,
    emergencyContact: input.emergencyContact,
  }
}

function changedFields(before: PublicShape, after: PublicShape): PublicField[] {
  return PUBLIC_FIELDS.filter(
    (field) => JSON.stringify(before[field]) !== JSON.stringify(after[field]),
  ).sort()
}

// Cairo today comes from the injected clock; birth dates are compared as calendar dates.
function assertNotFutureBirthDate(
  birthDate: string | null | undefined,
  now: Date,
): void {
  if (birthDate === null || birthDate === undefined) return
  if (birthDate > cairoDate(now.toISOString())) {
    throw new AppError("VALIDATION_ERROR", [
      { path: "body.birthDate", code: "future" },
    ])
  }
}

export function createPatientsService(
  deps: PatientsServiceDeps,
): PatientsService {
  const repo = deps.repo ?? DEFAULT_REPO

  return {
    async list(scope, query) {
      const search = planPatientSearch(query.q)
      if (search.kind === "none") {
        return {
          data: [],
          page: query.page,
          pageSize: query.pageSize,
          total: 0,
        }
      }
      const result = await repo.listPatients(
        scope,
        search,
        query.page,
        query.pageSize,
      )
      return patientListSchema.parse({
        data: result.rows.map((row) => patientSchema.parse(row)),
        page: query.page,
        pageSize: query.pageSize,
        total: result.total,
      })
    },

    async get(scope, id) {
      const found = await repo.findPatient(scope, id)
      if (found === undefined) {
        throw new AppError("NOT_FOUND")
      }
      return found
    },

    async create(scope, input) {
      const now = deps.clock()
      assertNotFutureBirthDate(input.birthDate, now)
      const instant = now.toISOString()
      const id = deps.newId()
      try {
        await repo.insertPatient(scope, {
          id,
          createdAt: instant,
          updatedAt: instant,
          ...toColumns(input),
        })
        await repo.insertAudit(scope, {
          id: deps.newId(),
          entityId: id,
          action: "create",
          diffJson: { fields: [...PUBLIC_FIELDS].sort() },
          createdAt: instant,
        })
      } catch (error) {
        throw mapPatientDbError(error)
      }
      const created = await repo.findPatient(scope, id)
      if (created === undefined) {
        throw new AppError("INTERNAL_ERROR")
      }
      return created
    },

    async patch(scope, id, input) {
      const now = deps.clock()
      assertNotFutureBirthDate(input.birthDate, now)
      if (!(await repo.lockPatient(scope, id))) {
        throw new AppError("NOT_FOUND")
      }
      const current = await repo.findPatient(scope, id)
      if (current === undefined) {
        throw new AppError("NOT_FOUND")
      }
      const defined = Object.fromEntries(
        Object.entries(input).filter(([, value]) => value !== undefined),
      )
      const next = patientSchema.parse({ ...current, ...defined })
      const changed = changedFields(current, next)
      if (changed.length === 0) {
        return current
      }

      const instant = now.toISOString()
      try {
        await repo.updatePatient(scope, id, {
          ...toColumns(next),
          updatedAt: instant,
        })
        await repo.insertAudit(scope, {
          id: deps.newId(),
          entityId: id,
          action: "update",
          diffJson: { fields: changed },
          createdAt: instant,
        })
      } catch (error) {
        throw mapPatientDbError(error)
      }
      const updated = await repo.findPatient(scope, id)
      if (updated === undefined) {
        throw new AppError("INTERNAL_ERROR")
      }
      return updated
    },

    async duplicates(scope, input) {
      const rows = await repo.findDuplicates(scope, {
        fullNameNormalized: normalizePatientName(input.fullName),
        birthDate: input.birthDate,
        phoneE164: input.phoneE164,
        nationalId: input.nationalId,
        excludeId: input.excludeId ?? null,
        limit: DUPLICATE_ROW_LIMIT,
      })
      // Reasons keep the contract order, one row per patient.
      const data = rows.map((row) => {
        const matchedOn: PatientDuplicateMatch[] = []
        if (row.nationalMatch) matchedOn.push("nationalId")
        if (row.phoneMatch) matchedOn.push("phoneE164")
        if (row.nameMatch) matchedOn.push("fullNameAndBirthDate")
        return { id: row.id, fullName: row.fullName, matchedOn }
      })
      return patientDuplicatesSchema.parse({ data }).data
    },
  }
}
