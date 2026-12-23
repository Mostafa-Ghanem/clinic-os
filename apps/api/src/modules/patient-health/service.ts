import type { Id, Instant } from "@clinic-os/shared/base"
import { cairoDate } from "@clinic-os/shared/free-slots"
import {
  type Allergy,
  type AllergyCreate,
  type AllergyStatusValue,
  allergySchema,
  type Condition,
  type ConditionCreate,
  type ConditionStatus,
  conditionSchema,
  type Health,
  healthSchema,
} from "@clinic-os/shared/patient-records"
import { AppError } from "../../lib/http.ts"
import type { TenantContext } from "../../lib/tenancy.ts"
import { recordMedicalAccess } from "../medical-access/service.ts"
import {
  type AuditRow,
  countActiveAllergies,
  countActiveConditions,
  findActiveAllergy,
  findActiveCondition,
  icd10Exists,
  insertAllergy,
  insertCondition,
  insertHealthAudit,
  listActiveAllergies,
  listActiveConditions,
  lockPatientForWrite,
  readAllergyStatus,
  setAllergyStatus,
  softDeleteAllergy,
  softDeleteCondition,
  updateConditionStatus,
} from "./repo.ts"

export const MAX_ACTIVE_ROWS_PER_TYPE = 100
const ALLERGY_FIELDS = [
  "reaction",
  "severity",
  "substanceCode",
  "substanceText",
]
const CONDITION_FIELDS = ["icd10Code", "onsetDate", "status", "text"]

export interface PatientHealthServiceDeps {
  readonly clock: () => Date
  readonly newId: () => Id
}

export function createPatientHealthService(deps: PatientHealthServiceDeps) {
  const now = (): Instant => deps.clock().toISOString()

  async function audit(
    scope: TenantContext,
    row: Omit<AuditRow, "id" | "createdAt"> & { readonly at: Instant },
  ): Promise<void> {
    await insertHealthAudit(scope, {
      id: deps.newId(),
      entity: row.entity,
      entityId: row.entityId,
      action: row.action,
      fields: row.fields,
      createdAt: row.at,
    })
  }

  // Every write locks the live patient first, in its own statement.
  async function lockOrFail(scope: TenantContext, patientId: Id) {
    const patient = await lockPatientForWrite(scope, patientId)
    if (patient === undefined) {
      throw new AppError("NOT_FOUND")
    }
    return patient
  }

  async function moveAllergyStatus(
    scope: TenantContext,
    patientId: Id,
    status: AllergyStatusValue,
    at: Instant,
  ): Promise<void> {
    await setAllergyStatus(scope, patientId, status, at)
    await audit(scope, {
      entity: "patient",
      entityId: patientId,
      action: "status_change",
      fields: ["allergyStatus"],
      at,
    })
  }

  async function readHealth(
    scope: TenantContext,
    patientId: Id,
  ): Promise<Health> {
    const allergyStatus = await readAllergyStatus(scope, patientId)
    if (allergyStatus === undefined) {
      throw new AppError("NOT_FOUND")
    }
    return healthSchema.parse({
      allergyStatus,
      allergies: await listActiveAllergies(scope, patientId),
      conditions: await listActiveConditions(scope, patientId),
    })
  }

  return {
    // Records the medical access before reading, so a missing patient never reaches the response.
    async getHealth(scope: TenantContext, patientId: Id): Promise<Health> {
      await recordMedicalAccess(
        scope,
        patientId,
        "health",
        deps.clock,
        deps.newId,
      )
      return readHealth(scope, patientId)
    },

    async addAllergy(
      scope: TenantContext,
      patientId: Id,
      input: AllergyCreate,
    ): Promise<Allergy> {
      const patient = await lockOrFail(scope, patientId)
      if (
        (await countActiveAllergies(scope, patientId)) >=
        MAX_ACTIVE_ROWS_PER_TYPE
      ) {
        throw new AppError("CONFLICT")
      }
      const id = deps.newId()
      const at = now()
      await insertAllergy(scope, { ...input, id, patientId, at })
      await audit(scope, {
        entity: "allergy",
        entityId: id,
        action: "create",
        fields: ALLERGY_FIELDS,
        at,
      })
      if (patient.allergyStatus !== "recorded") {
        await moveAllergyStatus(scope, patientId, "recorded", at)
      }
      return allergySchema.parse({ ...input, id, createdAt: at })
    },

    async deleteAllergy(
      scope: TenantContext,
      patientId: Id,
      allergyId: Id,
    ): Promise<void> {
      const patient = await lockOrFail(scope, patientId)
      if (!(await findActiveAllergy(scope, patientId, allergyId))) {
        throw new AppError("NOT_FOUND")
      }
      const at = now()
      await softDeleteAllergy(scope, patientId, allergyId, at)
      await audit(scope, {
        entity: "allergy",
        entityId: allergyId,
        action: "delete",
        fields: ["deletedAt"],
        at,
      })
      // Removing the last allergy means unknown, never none_known: nothing was asserted.
      if (
        patient.allergyStatus === "recorded" &&
        (await countActiveAllergies(scope, patientId)) === 0
      ) {
        await moveAllergyStatus(scope, patientId, "unknown", at)
      }
    },

    async setAllergyStatus(
      scope: TenantContext,
      patientId: Id,
      status: "none_known" | "unknown",
    ): Promise<Health> {
      const patient = await lockOrFail(scope, patientId)
      if ((await countActiveAllergies(scope, patientId)) > 0) {
        throw new AppError("CONFLICT")
      }
      if (patient.allergyStatus !== status) {
        await moveAllergyStatus(scope, patientId, status, now())
      }
      return readHealth(scope, patientId)
    },

    async addCondition(
      scope: TenantContext,
      patientId: Id,
      input: ConditionCreate,
    ): Promise<Condition> {
      await lockOrFail(scope, patientId)
      const at = now()
      if (input.icd10Code === null) {
        throw new AppError("VALIDATION_ERROR", [
          { path: "body.icd10Code", code: "required" },
        ])
      }
      if (!(await icd10Exists(scope, input.icd10Code))) {
        throw new AppError("VALIDATION_ERROR", [
          { path: "body.icd10Code", code: "unknown" },
        ])
      }
      if (input.onsetDate !== null && input.onsetDate > cairoDate(at)) {
        throw new AppError("VALIDATION_ERROR", [
          { path: "body.onsetDate", code: "future" },
        ])
      }
      if (
        (await countActiveConditions(scope, patientId)) >=
        MAX_ACTIVE_ROWS_PER_TYPE
      ) {
        throw new AppError("CONFLICT")
      }
      const id = deps.newId()
      await insertCondition(scope, {
        ...input,
        id,
        patientId,
        icd10Code: input.icd10Code,
        at,
      })
      await audit(scope, {
        entity: "condition",
        entityId: id,
        action: "create",
        fields: CONDITION_FIELDS,
        at,
      })
      return conditionSchema.parse({ ...input, id, createdAt: at })
    },

    async patchCondition(
      scope: TenantContext,
      patientId: Id,
      conditionId: Id,
      status: ConditionStatus,
    ): Promise<Condition> {
      await lockOrFail(scope, patientId)
      const current = await findActiveCondition(scope, patientId, conditionId)
      if (current === undefined) {
        throw new AppError("NOT_FOUND")
      }
      if (current.status === status) {
        return current
      }
      const at = now()
      await updateConditionStatus(scope, patientId, conditionId, status, at)
      await audit(scope, {
        entity: "condition",
        entityId: conditionId,
        action: "status_change",
        fields: ["status"],
        at,
      })
      return conditionSchema.parse({ ...current, status })
    },

    async deleteCondition(
      scope: TenantContext,
      patientId: Id,
      conditionId: Id,
    ): Promise<void> {
      await lockOrFail(scope, patientId)
      if (!(await findActiveCondition(scope, patientId, conditionId))) {
        throw new AppError("NOT_FOUND")
      }
      const at = now()
      await softDeleteCondition(scope, patientId, conditionId, at)
      await audit(scope, {
        entity: "condition",
        entityId: conditionId,
        action: "delete",
        fields: ["deletedAt"],
        at,
      })
    },
  }
}
