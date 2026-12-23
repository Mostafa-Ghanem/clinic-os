import type { ErrorDetail, Id } from "@clinic-os/shared/base"
import {
  ALLERGY_STATUSES,
  type AllergyStatus,
  evaluatePrescriptionChecks,
  type PrescriptionCheck,
  type PrescriptionDto,
  type PrescriptionPrint,
  type PrescriptionPut,
  prescriptionDtoSchema,
} from "@clinic-os/shared/prescriptions"
import { AppError } from "../../lib/http.ts"
import type { TenantContext } from "../../lib/tenancy.ts"
import { recordMedicalAccess } from "../medical-access/service.ts"
import {
  branchOfAppointment,
  type CatalogFacts,
  findHeader,
  findLivePatient,
  findVisit,
  insertAudit,
  insertHeader,
  listItems,
  loadCatalogFacts,
  type NewItem,
  providerIdForUser,
  replaceItems,
  type StoredHeader,
  type StoredItem,
  type StoredVisit,
  updateHeader,
} from "./repo.ts"

export interface PrescriptionDeps {
  readonly clock: () => Date
  readonly newId: () => Id
}

interface Canon {
  readonly advice: string | null
  readonly nextVisitDate: string | null
  readonly items: readonly (readonly [
    string | null,
    string | null,
    string,
    string,
    string,
    string | null,
  ])[]
}

// Pure helpers. Timestamps are read from the database as text, then compared in UTC milliseconds.
export function toMillis(value: string): number {
  const normalized = value.replace(" ", "T").replace(/([+-][0-9]{2})$/, "$1:00")
  const parsed = Date.parse(normalized)
  if (Number.isNaN(parsed)) throw new Error("Invalid database timestamp")
  return parsed
}

export function nextStamp(nowMs: number, storedMs: number): number {
  return Math.max(nowMs, storedMs + 1)
}

export function canonicalKey(value: Canon): string {
  return JSON.stringify(value)
}

export function changedFields(prev: Canon | null, next: Canon): string[] {
  if (prev === null) return ["advice", "items", "nextVisitDate"]
  const fields: string[] = []
  if (JSON.stringify(prev.advice) !== JSON.stringify(next.advice))
    fields.push("advice")
  if (JSON.stringify(prev.items) !== JSON.stringify(next.items))
    fields.push("items")
  if (prev.nextVisitDate !== next.nextVisitDate) fields.push("nextVisitDate")
  return fields.sort()
}

function canonicalOf(input: {
  readonly advice: string | null
  readonly nextVisitDate: string | null
  readonly items: readonly {
    readonly drugId: Id | null
    readonly freeText: string | null
    readonly dose: string
    readonly frequency: string
    readonly duration: string
    readonly route: string | null
  }[]
}): Canon {
  return {
    advice: input.advice,
    nextVisitDate: input.nextVisitDate,
    items: input.items.map(
      (item) =>
        [
          item.drugId,
          item.freeText,
          item.dose,
          item.frequency,
          item.duration,
          item.route,
        ] as const,
    ),
  }
}

function allergyStatusOf(value: string): AllergyStatus {
  const status = ALLERGY_STATUSES.find((candidate) => candidate === value)
  if (status === undefined) throw new Error("Unknown allergy status")
  return status
}

// Stored and requested items share one safety rule. A retired or free-text
// item has no ingredient codes and reads as unverified.
export function evaluateSafety(
  facts: CatalogFacts,
  items: readonly { readonly position: number; readonly drugId: Id | null }[],
  allergyStatus: string,
): PrescriptionCheck[] {
  return evaluatePrescriptionChecks({
    items: items.map((item) => {
      const codes =
        item.drugId === null || !facts.activeDrugIds.has(item.drugId)
          ? undefined
          : facts.ingredientsByDrug.get(item.drugId)
      return {
        position: item.position,
        ingredientCodes:
          codes === undefined || codes.length === 0 ? null : [...codes],
      }
    }),
    allergyCodes: facts.allergyCodes,
    allergyStatus: allergyStatusOf(allergyStatus),
    pairs: facts.pairs,
  })
}

// One 400 detail per blocked position, so the client can point at each item.
export function blockDetails(
  checks: readonly PrescriptionCheck[],
): ErrorDetail[] {
  const details: ErrorDetail[] = []
  for (const check of checks) {
    if (check.severity !== "block") continue
    for (const position of check.positions) {
      details.push({ path: `body.items.${position - 1}`, code: check.kind })
    }
  }
  return details
}

function toIso(value: string): string {
  return new Date(toMillis(value)).toISOString()
}

function assertReader(scope: TenantContext): void {
  if (scope.role !== "owner" && scope.role !== "doctor") {
    throw new AppError("FORBIDDEN")
  }
}

// Owners write any visit. A doctor writes only visits of their own provider row.
async function assertWriter(
  scope: TenantContext,
  visit: StoredVisit,
): Promise<void> {
  if (scope.role === "owner") return
  if (
    scope.role === "doctor" &&
    (await providerIdForUser(scope)) === visit.providerId
  ) {
    return
  }
  throw new AppError("FORBIDDEN")
}

async function assertNoBlock(
  scope: TenantContext,
  patientId: Id,
  items: readonly { readonly drugId: Id | null }[],
  allergyStatus: string,
): Promise<void> {
  const facts = await loadCatalogFacts(
    scope,
    patientId,
    items.flatMap((item) => (item.drugId === null ? [] : [item.drugId])),
  )
  const checks = evaluateSafety(
    facts,
    items.map((item, index) => ({ position: index + 1, drugId: item.drugId })),
    allergyStatus,
  )
  const details = blockDetails(checks)
  if (details.length > 0) throw new AppError("VALIDATION_ERROR", details)
}

// Writes also refuse a drug that is missing or retired from the catalog.
// Stored items are exempt, so historical prescriptions stay printable.
async function assertWritable(
  scope: TenantContext,
  patientId: Id,
  items: readonly { readonly drugId: Id | null }[],
  allergyStatus: string,
): Promise<void> {
  const drugIds = items.flatMap((item) =>
    item.drugId === null ? [] : [item.drugId],
  )
  const facts = await loadCatalogFacts(scope, patientId, drugIds)
  items.forEach((item, index) => {
    if (item.drugId !== null && !facts.activeDrugIds.has(item.drugId)) {
      throw new AppError("VALIDATION_ERROR", [
        { path: `body.items.${index}.drugId`, code: "drug_unavailable" },
      ])
    }
  })
  await assertNoBlock(scope, patientId, items, allergyStatus)
}

async function toDto(
  scope: TenantContext,
  patientId: Id,
  visit: StoredVisit,
  header: StoredHeader,
  items: readonly StoredItem[],
  allergyStatus: string,
): Promise<PrescriptionDto> {
  const facts = await loadCatalogFacts(
    scope,
    patientId,
    items.flatMap((item) => (item.drugId === null ? [] : [item.drugId])),
  )
  const branchId =
    visit.appointmentId === null
      ? null
      : await branchOfAppointment(scope, visit.appointmentId)
  return prescriptionDtoSchema.parse({
    id: header.id,
    visitId: visit.id,
    patientId,
    providerId: visit.providerId,
    branchId,
    visitAt: toIso(visit.createdAt),
    advice: header.advice,
    nextVisitDate: header.nextVisitDate,
    printedAt: header.printedAt === null ? null : toIso(header.printedAt),
    updatedAt: toIso(header.updatedAt),
    items: items.map((item) => ({
      id: item.id,
      position: item.position,
      drugId: item.drugId,
      freeText: item.freeText,
      dose: item.dose,
      frequency: item.frequency,
      duration: item.duration,
      route: item.route,
      drugLabel:
        item.drugId === null
          ? null
          : { nameAr: item.drugNameAr, nameEn: item.drugNameEn },
    })),
    checks: evaluateSafety(facts, items, allergyStatus),
  })
}

async function readBack(
  scope: TenantContext,
  patientId: Id,
  visit: StoredVisit,
  header: StoredHeader,
  allergyStatus: string,
): Promise<PrescriptionDto> {
  const items = await listItems(scope, header.id)
  return toDto(scope, patientId, visit, header, items, allergyStatus)
}

function buildItems(
  items: PrescriptionPut["items"],
  newId: () => Id,
): NewItem[] {
  return items.map((item, index) => ({
    id: newId(),
    position: index + 1,
    drugId: item.drugId,
    freeText: item.freeText,
    dose: item.dose,
    frequency: item.frequency,
    duration: item.duration,
    route: item.route,
  }))
}

function storedCanon(
  header: StoredHeader,
  items: readonly StoredItem[],
): Canon {
  return canonicalOf({
    advice: header.advice,
    nextVisitDate: header.nextVisitDate,
    items: items.map((item) => ({
      drugId: item.drugId,
      freeText: item.freeText,
      dose: item.dose,
      frequency: item.frequency,
      duration: item.duration,
      route: item.route,
    })),
  })
}

function assertStamp(expected: string | null, header: StoredHeader): number {
  const storedMs = toMillis(header.updatedAt)
  if (expected === null || Date.parse(expected) !== storedMs) {
    throw new AppError("CONFLICT")
  }
  return storedMs
}

export async function getPrescription(
  scope: TenantContext,
  deps: PrescriptionDeps,
  patientId: Id,
  visitId: Id,
): Promise<PrescriptionDto> {
  assertReader(scope)
  const visit = await findVisit(scope, visitId, patientId, false)
  const header =
    visit === undefined ? undefined : await findHeader(scope, visitId)
  if (visit === undefined || header === undefined)
    throw new AppError("NOT_FOUND")
  const patient = await findLivePatient(scope, patientId, null)
  if (patient === undefined) throw new AppError("NOT_FOUND")
  const dto = await readBack(
    scope,
    patientId,
    visit,
    header,
    patient.allergyStatus,
  )
  await recordMedicalAccess(
    scope,
    patientId,
    "prescription",
    deps.clock,
    deps.newId,
  )
  return dto
}

export async function putPrescription(
  scope: TenantContext,
  deps: PrescriptionDeps,
  patientId: Id,
  visitId: Id,
  input: PrescriptionPut,
): Promise<{ readonly dto: PrescriptionDto; readonly created: boolean }> {
  // Patient FOR SHARE, then visit FOR UPDATE, each in its own statement.
  const patient = await findLivePatient(scope, patientId, "share")
  if (patient === undefined) throw new AppError("NOT_FOUND")
  const visit = await findVisit(scope, visitId, patientId, true)
  if (visit === undefined) throw new AppError("NOT_FOUND")
  await assertWriter(scope, visit)

  const now = deps.clock()
  const nowIso = now.toISOString()
  const next = canonicalOf(input)
  const header = await findHeader(scope, visitId)

  if (header === undefined) {
    if (input.expectedUpdatedAt !== null) throw new AppError("CONFLICT")
    await assertWritable(scope, patientId, input.items, patient.allergyStatus)
    const id = deps.newId()
    await insertHeader(scope, {
      id,
      visitId,
      patientId,
      advice: input.advice,
      nextVisitDate: input.nextVisitDate,
      stamp: nowIso,
    })
    await replaceItems(scope, id, nowIso, buildItems(input.items, deps.newId))
    await insertAudit(scope, {
      id: deps.newId(),
      entityId: id,
      action: "create",
      diffJson: {
        fields: changedFields(null, next),
        itemCount: input.items.length,
      },
      createdAt: nowIso,
    })
    const created = await findHeader(scope, visitId)
    if (created === undefined) throw new Error("Prescription header missing")
    return {
      dto: await readBack(
        scope,
        patientId,
        visit,
        created,
        patient.allergyStatus,
      ),
      created: true,
    }
  }

  const storedMs = assertStamp(input.expectedUpdatedAt, header)
  const items = await listItems(scope, header.id)
  if (canonicalKey(storedCanon(header, items)) === canonicalKey(next)) {
    return {
      dto: await readBack(
        scope,
        patientId,
        visit,
        header,
        patient.allergyStatus,
      ),
      created: false,
    }
  }
  await assertWritable(scope, patientId, input.items, patient.allergyStatus)
  await updateHeader(scope, header.id, {
    advice: input.advice,
    nextVisitDate: input.nextVisitDate,
    updatedAt: new Date(nextStamp(now.getTime(), storedMs)).toISOString(),
  })
  await replaceItems(
    scope,
    header.id,
    nowIso,
    buildItems(input.items, deps.newId),
  )
  await insertAudit(scope, {
    id: deps.newId(),
    entityId: header.id,
    action: "update",
    diffJson: {
      fields: changedFields(storedCanon(header, items), next),
      itemCount: input.items.length,
    },
    createdAt: nowIso,
  })
  const updated = await findHeader(scope, visitId)
  if (updated === undefined) throw new Error("Prescription header missing")
  return {
    dto: await readBack(
      scope,
      patientId,
      visit,
      updated,
      patient.allergyStatus,
    ),
    created: false,
  }
}

// Records the print request time, not the physical output. Stored items are
// checked again, so an allergy recorded after saving still blocks the print.
export async function printPrescription(
  scope: TenantContext,
  deps: PrescriptionDeps,
  patientId: Id,
  visitId: Id,
  input: PrescriptionPrint,
): Promise<PrescriptionDto> {
  const patient = await findLivePatient(scope, patientId, "share")
  if (patient === undefined) throw new AppError("NOT_FOUND")
  const visit = await findVisit(scope, visitId, patientId, true)
  if (visit === undefined) throw new AppError("NOT_FOUND")
  await assertWriter(scope, visit)
  const header = await findHeader(scope, visitId)
  if (header === undefined) throw new AppError("NOT_FOUND")
  const storedMs = assertStamp(input.expectedUpdatedAt, header)
  const items = await listItems(scope, header.id)
  await assertNoBlock(
    scope,
    patientId,
    items.map((item) => ({ drugId: item.drugId })),
    patient.allergyStatus,
  )
  const now = deps.clock()
  await updateHeader(scope, header.id, {
    printedAt: now.toISOString(),
    updatedAt: new Date(nextStamp(now.getTime(), storedMs)).toISOString(),
  })
  await insertAudit(scope, {
    id: deps.newId(),
    entityId: header.id,
    action: "update",
    diffJson: { fields: ["printedAt"], itemCount: items.length },
    createdAt: now.toISOString(),
  })
  const printed = await findHeader(scope, visitId)
  if (printed === undefined) throw new Error("Prescription header missing")
  return readBack(scope, patientId, visit, printed, patient.allergyStatus)
}
