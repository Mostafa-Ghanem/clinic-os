import { type AuditAction, auditLog } from "@clinic-os/db/schema/audit"
import { allergies } from "@clinic-os/db/schema/patient-records"
import { patients } from "@clinic-os/db/schema/patients"
import {
  drugIngredients,
  drugInteractions,
  drugs,
  prescriptionItems,
  prescriptions,
} from "@clinic-os/db/schema/prescriptions"
import { appointments } from "@clinic-os/db/schema/scheduling"
import { providers } from "@clinic-os/db/schema/staff"
import { visits } from "@clinic-os/db/schema/visits"
import type { Id } from "@clinic-os/shared/base"
import type { SyntheticPair } from "@clinic-os/shared/prescriptions"
import { and, asc, eq, inArray, isNull } from "drizzle-orm"
import type { TenantContext } from "../../lib/tenancy.ts"

export interface StoredHeader {
  readonly id: Id
  readonly advice: string | null
  readonly nextVisitDate: string | null
  readonly printedAt: string | null
  readonly updatedAt: string
  readonly createdAt: string
}

export interface StoredItem {
  readonly id: Id
  readonly position: number
  readonly drugId: Id | null
  readonly freeText: string | null
  readonly dose: string
  readonly frequency: string
  readonly duration: string
  readonly route: string | null
  readonly drugNameAr: string | null
  readonly drugNameEn: string | null
}

export interface NewItem {
  readonly id: Id
  readonly position: number
  readonly drugId: Id | null
  readonly freeText: string | null
  readonly dose: string
  readonly frequency: string
  readonly duration: string
  readonly route: string | null
}

export interface CatalogFacts {
  readonly activeDrugIds: ReadonlySet<string>
  readonly ingredientsByDrug: ReadonlyMap<string, readonly string[]>
  readonly allergyCodes: readonly (string | null)[]
  readonly pairs: readonly SyntheticPair[]
}

export interface StoredVisit {
  readonly id: Id
  readonly providerId: Id
  readonly appointmentId: Id | null
  readonly createdAt: string
}

// Each lock is its own statement: patient FOR SHARE, then visit FOR UPDATE.
export async function findLivePatient(
  scope: TenantContext,
  patientId: Id,
  lock: "share" | null,
): Promise<{ readonly allergyStatus: string } | undefined> {
  const query = scope.orm
    .select({ allergyStatus: patients.allergyStatus })
    .from(patients)
    .where(
      and(
        eq(patients.clinicId, scope.clinicId),
        eq(patients.id, patientId),
        isNull(patients.deletedAt),
      ),
    )
    .limit(1)
  const [row] = lock === null ? await query : await query.for("share")
  return row
}

export async function findVisit(
  scope: TenantContext,
  visitId: Id,
  patientId: Id,
  lock: boolean,
): Promise<StoredVisit | undefined> {
  const query = scope.orm
    .select({
      id: visits.id,
      providerId: visits.providerId,
      appointmentId: visits.appointmentId,
      createdAt: visits.createdAt,
    })
    .from(visits)
    .where(
      and(
        eq(visits.clinicId, scope.clinicId),
        eq(visits.id, visitId),
        eq(visits.patientId, patientId),
        isNull(visits.deletedAt),
      ),
    )
    .limit(1)
  const [row] = lock ? await query.for("update") : await query
  return row
}

export async function providerIdForUser(
  scope: TenantContext,
): Promise<Id | undefined> {
  const [row] = await scope.orm
    .select({ id: providers.id })
    .from(providers)
    .where(
      and(
        eq(providers.clinicId, scope.clinicId),
        eq(providers.userId, scope.userId),
        isNull(providers.deletedAt),
      ),
    )
    .limit(1)
  return row?.id
}

export async function branchOfAppointment(
  scope: TenantContext,
  appointmentId: Id,
): Promise<Id | null> {
  const [row] = await scope.orm
    .select({ branchId: appointments.branchId })
    .from(appointments)
    .where(
      and(
        eq(appointments.clinicId, scope.clinicId),
        eq(appointments.id, appointmentId),
      ),
    )
    .limit(1)
  return row?.branchId ?? null
}

export async function findHeader(
  scope: TenantContext,
  visitId: Id,
): Promise<StoredHeader | undefined> {
  const [row] = await scope.orm
    .select({
      id: prescriptions.id,
      advice: prescriptions.advice,
      nextVisitDate: prescriptions.nextVisitDate,
      printedAt: prescriptions.printedAt,
      updatedAt: prescriptions.updatedAt,
      createdAt: prescriptions.createdAt,
    })
    .from(prescriptions)
    .where(
      and(
        eq(prescriptions.clinicId, scope.clinicId),
        eq(prescriptions.visitId, visitId),
        isNull(prescriptions.deletedAt),
      ),
    )
    .limit(1)
  return row
}

export async function listItems(
  scope: TenantContext,
  prescriptionId: Id,
): Promise<StoredItem[]> {
  return await scope.orm
    .select({
      id: prescriptionItems.id,
      position: prescriptionItems.position,
      drugId: prescriptionItems.drugId,
      freeText: prescriptionItems.freeText,
      dose: prescriptionItems.dose,
      frequency: prescriptionItems.frequency,
      duration: prescriptionItems.duration,
      route: prescriptionItems.route,
      drugNameAr: drugs.tradeNameAr,
      drugNameEn: drugs.tradeNameEn,
    })
    .from(prescriptionItems)
    .leftJoin(drugs, eq(drugs.id, prescriptionItems.drugId))
    .where(
      and(
        eq(prescriptionItems.clinicId, scope.clinicId),
        eq(prescriptionItems.prescriptionId, prescriptionId),
        isNull(prescriptionItems.deletedAt),
      ),
    )
    .orderBy(asc(prescriptionItems.position))
}

// Global catalog reads, plus this patient's active allergies.
export async function loadCatalogFacts(
  scope: TenantContext,
  patientId: Id,
  drugIds: readonly Id[],
): Promise<CatalogFacts> {
  const allergyRows = await scope.orm
    .select({ substanceCode: allergies.substanceCode })
    .from(allergies)
    .where(
      and(
        eq(allergies.clinicId, scope.clinicId),
        eq(allergies.patientId, patientId),
        isNull(allergies.deletedAt),
      ),
    )
  const unique = [...new Set(drugIds)]
  const drugRows =
    unique.length === 0
      ? []
      : await scope.orm
          .select({ id: drugs.id, deletedAt: drugs.deletedAt })
          .from(drugs)
          .where(inArray(drugs.id, unique))
  const activeDrugIds = new Set(
    drugRows.filter((row) => row.deletedAt === null).map((row) => row.id),
  )
  const ingredientRows =
    activeDrugIds.size === 0
      ? []
      : await scope.orm
          .select({
            drugId: drugIngredients.drugId,
            code: drugIngredients.ingredientCode,
          })
          .from(drugIngredients)
          .where(inArray(drugIngredients.drugId, [...activeDrugIds]))
  const ingredientsByDrug = new Map<string, string[]>()
  for (const row of ingredientRows) {
    const codes = ingredientsByDrug.get(row.drugId) ?? []
    codes.push(row.code)
    ingredientsByDrug.set(row.drugId, codes)
  }
  const codes = [...new Set(ingredientRows.map((row) => row.code))]
  const pairRows =
    codes.length === 0
      ? []
      : await scope.orm
          .select({
            a: drugInteractions.ingredientA,
            b: drugInteractions.ingredientB,
            severity: drugInteractions.severity,
          })
          .from(drugInteractions)
          .where(
            and(
              inArray(drugInteractions.ingredientA, codes),
              inArray(drugInteractions.ingredientB, codes),
            ),
          )
  return {
    activeDrugIds,
    ingredientsByDrug,
    allergyCodes: allergyRows.map((row) => row.substanceCode),
    pairs: pairRows,
  }
}

export async function insertHeader(
  scope: TenantContext,
  row: {
    readonly id: Id
    readonly visitId: Id
    readonly patientId: Id
    readonly advice: string | null
    readonly nextVisitDate: string | null
    readonly stamp: string
  },
): Promise<void> {
  await scope.orm.insert(prescriptions).values({
    id: row.id,
    clinicId: scope.clinicId,
    visitId: row.visitId,
    patientId: row.patientId,
    advice: row.advice,
    nextVisitDate: row.nextVisitDate,
    createdAt: row.stamp,
    updatedAt: row.stamp,
  })
}

export async function updateHeader(
  scope: TenantContext,
  id: Id,
  values: {
    readonly advice?: string | null
    readonly nextVisitDate?: string | null
    readonly printedAt?: string
    readonly updatedAt: string
  },
): Promise<void> {
  await scope.orm
    .update(prescriptions)
    .set(values)
    .where(
      and(eq(prescriptions.clinicId, scope.clinicId), eq(prescriptions.id, id)),
    )
}

// Replaces the active items by soft delete, then inserts the new list.
export async function replaceItems(
  scope: TenantContext,
  prescriptionId: Id,
  now: string,
  items: readonly NewItem[],
): Promise<void> {
  await scope.orm
    .update(prescriptionItems)
    .set({ deletedAt: now })
    .where(
      and(
        eq(prescriptionItems.clinicId, scope.clinicId),
        eq(prescriptionItems.prescriptionId, prescriptionId),
        isNull(prescriptionItems.deletedAt),
      ),
    )
  await scope.orm.insert(prescriptionItems).values(
    items.map((item) => ({
      id: item.id,
      clinicId: scope.clinicId,
      prescriptionId,
      drugId: item.drugId,
      freeText: item.freeText,
      dose: item.dose,
      frequency: item.frequency,
      duration: item.duration,
      route: item.route,
      position: item.position,
      createdAt: now,
      updatedAt: now,
    })),
  )
}

// Audit rows carry field names and counts only, never clinical content.
export async function insertAudit(
  scope: TenantContext,
  event: {
    readonly id: Id
    readonly entityId: Id
    readonly action: AuditAction
    readonly diffJson: Record<string, unknown>
    readonly createdAt: string
  },
): Promise<void> {
  await scope.orm.insert(auditLog).values({
    id: event.id,
    clinicId: scope.clinicId,
    actorId: scope.userId,
    entity: "prescription",
    entityId: event.entityId,
    action: event.action,
    diffJson: event.diffJson,
    createdAt: event.createdAt,
  })
}
