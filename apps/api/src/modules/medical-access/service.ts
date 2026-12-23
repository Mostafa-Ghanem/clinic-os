import type { Id } from "@clinic-os/shared/base"
import {
  type MedicalAccessList,
  type MedicalAccessSource,
  medicalAccessListSchema,
  medicalAccessSourceSchema,
} from "@clinic-os/shared/patient-records"
import { AppError } from "../../lib/http.ts"
import type { TenantContext } from "../../lib/tenancy.ts"
import {
  insertMedicalAccess,
  listMedicalAccess,
  patientIsLive,
  toMedicalAccess,
} from "./repo.ts"

// Call inside the same tenant transaction, after authorization and before the response.
// An insert failure throws, so the caller's protected read never reaches the response.
export async function recordMedicalAccess(
  scope: TenantContext,
  patientId: Id,
  source: MedicalAccessSource,
  clock: () => Date,
  newId: () => Id,
): Promise<void> {
  const validSource = medicalAccessSourceSchema.parse(source)
  if (!(await patientIsLive(scope, patientId))) {
    throw new AppError("NOT_FOUND")
  }
  await insertMedicalAccess(scope, {
    id: newId(),
    patientId,
    source: validSource,
    createdAt: clock().toISOString(),
  })
}

export async function getMedicalAccessHistory(
  scope: TenantContext,
  patientId: Id,
  page: number,
  pageSize: number,
): Promise<MedicalAccessList> {
  if (!(await patientIsLive(scope, patientId))) {
    throw new AppError("NOT_FOUND")
  }
  const result = await listMedicalAccess(scope, patientId, page, pageSize)
  return medicalAccessListSchema.parse({
    data: result.rows.map((row) => toMedicalAccess(row)),
    page,
    pageSize,
    total: result.total,
  })
}
