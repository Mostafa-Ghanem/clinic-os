import { auditLog } from "@clinic-os/db/schema/audit"
import { icd10Codes } from "@clinic-os/db/schema/patient-records"
import { patients } from "@clinic-os/db/schema/patients"
import { appointments } from "@clinic-os/db/schema/scheduling"
import { providers } from "@clinic-os/db/schema/staff"
import {
  visitDiagnoses,
  visitRevisions,
  visits,
  vitals,
} from "@clinic-os/db/schema/visits"
import type { Id, Instant } from "@clinic-os/shared/base"
import type { Diagnosis, Vitals } from "@clinic-os/shared/visits"
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm"
import type { TenantContext } from "../../lib/tenancy.ts"

export interface VisitHeader {
  readonly id: Id
  readonly patientId: Id
  readonly providerId: Id
  readonly providerName: string
  readonly appointmentId: Id | null
  readonly version: number
  readonly createdAt: Instant
  readonly updatedAt: Instant
  readonly vitals: Vitals
}

export interface VisitNotes {
  readonly complaint: string | null
  readonly history: string | null
  readonly exam: string | null
  readonly plan: string | null
  readonly nextVisitDate: string | null
}

export interface VisitContent extends VisitNotes {
  readonly vitals: Vitals
  readonly diagnoses: Diagnosis[]
}

const headerColumns = {
  id: visits.id,
  patientId: visits.patientId,
  providerId: visits.providerId,
  providerName: providers.displayName,
  appointmentId: visits.appointmentId,
  version: visits.version,
  createdAt: visits.createdAt,
  updatedAt: visits.updatedAt,
  bpSys: vitals.bpSys,
  bpDia: vitals.bpDia,
  pulse: vitals.pulse,
  tempC: vitals.tempC,
  spo2: vitals.spo2,
  weightKg: vitals.weightKg,
  heightCm: vitals.heightCm,
}

type HeaderRow = {
  readonly id: string
  readonly patientId: string
  readonly providerId: string
  readonly providerName: string
  readonly appointmentId: string | null
  readonly version: number
  readonly createdAt: string
  readonly updatedAt: string
  readonly bpSys: number | null
  readonly bpDia: number | null
  readonly pulse: number | null
  readonly tempC: string | null
  readonly spo2: number | null
  readonly weightKg: string | null
  readonly heightCm: string | null
}

function toHeader(row: HeaderRow): VisitHeader {
  return {
    id: row.id,
    patientId: row.patientId,
    providerId: row.providerId,
    providerName: row.providerName,
    appointmentId: row.appointmentId,
    version: row.version,
    createdAt: new Date(row.createdAt).toISOString(),
    updatedAt: new Date(row.updatedAt).toISOString(),
    vitals: {
      bpSys: row.bpSys,
      bpDia: row.bpDia,
      pulse: row.pulse,
      tempC: row.tempC,
      spo2: row.spo2,
      weightKg: row.weightKg,
      heightCm: row.heightCm,
    },
  }
}

function headerQuery(scope: TenantContext) {
  return scope.orm
    .select(headerColumns)
    .from(visits)
    .leftJoin(
      vitals,
      and(eq(vitals.clinicId, visits.clinicId), eq(vitals.visitId, visits.id)),
    )
    .innerJoin(
      providers,
      and(
        eq(providers.clinicId, visits.clinicId),
        eq(providers.id, visits.providerId),
      ),
    )
}

function liveVisitWhere(scope: TenantContext, patientId: Id) {
  return and(
    eq(visits.clinicId, scope.clinicId),
    eq(visits.patientId, patientId),
    isNull(visits.deletedAt),
  )
}

// Lists headers only: vitals plus the common fields. Narrative and diagnoses are never selected here.
export async function listHeaders(
  scope: TenantContext,
  patientId: Id,
  page: number,
  pageSize: number,
): Promise<{ readonly total: number; readonly rows: VisitHeader[] }> {
  const rows = await headerQuery(scope)
    .where(liveVisitWhere(scope, patientId))
    .orderBy(desc(visits.createdAt), desc(visits.id))
    .limit(pageSize)
    .offset((page - 1) * pageSize)
  const total = await scope.orm.$count(visits, liveVisitWhere(scope, patientId))
  return { total, rows: rows.map((row) => toHeader(row)) }
}

export async function findHeader(
  scope: TenantContext,
  patientId: Id,
  visitId: Id,
): Promise<VisitHeader | undefined> {
  const rows = await headerQuery(scope)
    .where(and(liveVisitWhere(scope, patientId), eq(visits.id, visitId)))
    .limit(1)
  const [row] = rows
  return row === undefined ? undefined : toHeader(row)
}

export async function findNotes(
  scope: TenantContext,
  visitId: Id,
): Promise<VisitNotes | undefined> {
  const rows = await scope.orm
    .select({
      complaint: visits.complaint,
      history: visits.history,
      exam: visits.exam,
      plan: visits.plan,
      nextVisitDate: visits.nextVisitDate,
    })
    .from(visits)
    .where(and(eq(visits.clinicId, scope.clinicId), eq(visits.id, visitId)))
    .limit(1)
  return rows[0]
}

export async function findActiveDiagnoses(
  scope: TenantContext,
  visitId: Id,
): Promise<Diagnosis[]> {
  const rows = await scope.orm
    .select({
      icd10Code: visitDiagnoses.icd10Code,
      text: visitDiagnoses.text,
      isPrimary: visitDiagnoses.isPrimary,
    })
    .from(visitDiagnoses)
    .where(
      and(
        eq(visitDiagnoses.clinicId, scope.clinicId),
        eq(visitDiagnoses.visitId, visitId),
        isNull(visitDiagnoses.deletedAt),
      ),
    )
    .orderBy(
      desc(visitDiagnoses.isPrimary),
      asc(visitDiagnoses.icd10Code),
      asc(visitDiagnoses.text),
    )
  return rows.map((row) => ({
    icd10Code: row.icd10Code,
    text: row.text,
    isPrimary: row.isPrimary,
  }))
}

// Locks the live patient in the same tenant transaction; returns false when it is missing.
export async function lockLivePatient(
  scope: TenantContext,
  patientId: Id,
): Promise<boolean> {
  const rows = await scope.orm
    .select({ id: patients.id })
    .from(patients)
    .where(
      and(
        eq(patients.clinicId, scope.clinicId),
        eq(patients.id, patientId),
        isNull(patients.deletedAt),
      ),
    )
    .for("share")
  return rows.length > 0
}

export async function findProviderIdForUser(
  scope: TenantContext,
  userId: Id,
): Promise<Id | undefined> {
  const rows = await scope.orm
    .select({ id: providers.id })
    .from(providers)
    .where(
      and(
        eq(providers.clinicId, scope.clinicId),
        eq(providers.userId, userId),
        isNull(providers.deletedAt),
      ),
    )
    .limit(1)
  return rows[0]?.id
}

export async function findActiveProvider(
  scope: TenantContext,
  providerId: Id,
): Promise<{ readonly displayName: string } | undefined> {
  const rows = await scope.orm
    .select({ displayName: providers.displayName })
    .from(providers)
    .where(
      and(
        eq(providers.clinicId, scope.clinicId),
        eq(providers.id, providerId),
        isNull(providers.deletedAt),
      ),
    )
    .limit(1)
  return rows[0]
}

export async function findAppointment(
  scope: TenantContext,
  appointmentId: Id,
): Promise<
  | { readonly patientId: Id; readonly providerId: Id; readonly status: string }
  | undefined
> {
  const rows = await scope.orm
    .select({
      patientId: appointments.patientId,
      providerId: appointments.providerId,
      status: appointments.status,
    })
    .from(appointments)
    .where(
      and(
        eq(appointments.clinicId, scope.clinicId),
        eq(appointments.id, appointmentId),
        isNull(appointments.deletedAt),
      ),
    )
    .limit(1)
  return rows[0]
}

export async function hasLiveVisitForAppointment(
  scope: TenantContext,
  appointmentId: Id,
): Promise<boolean> {
  const count = await scope.orm.$count(
    visits,
    and(
      eq(visits.clinicId, scope.clinicId),
      eq(visits.appointmentId, appointmentId),
      isNull(visits.deletedAt),
    ),
  )
  return count > 0
}

// Returns the ICD codes that are not in the catalog.
export async function findUnknownIcdCodes(
  scope: TenantContext,
  codes: string[],
): Promise<string[]> {
  if (codes.length === 0) return []
  const rows = await scope.orm
    .select({ code: icd10Codes.code })
    .from(icd10Codes)
    .where(inArray(icd10Codes.code, codes))
  const known = new Set(rows.map((row) => row.code))
  return codes.filter((code) => !known.has(code))
}

export async function insertVisit(
  scope: TenantContext,
  row: {
    readonly id: Id
    readonly patientId: Id
    readonly providerId: Id
    readonly appointmentId: Id | null
    readonly at: Instant
  },
): Promise<void> {
  await scope.orm.insert(visits).values({
    id: row.id,
    clinicId: scope.clinicId,
    patientId: row.patientId,
    providerId: row.providerId,
    appointmentId: row.appointmentId,
    createdAt: row.at,
    updatedAt: row.at,
    version: 1,
    customJson: {},
  })
}

export async function insertVitalsRow(
  scope: TenantContext,
  row: { readonly id: Id; readonly visitId: Id; readonly vitals: Vitals },
): Promise<void> {
  await scope.orm.insert(vitals).values({
    id: row.id,
    clinicId: scope.clinicId,
    visitId: row.visitId,
    ...row.vitals,
  })
}

// Conditional update: applies only when the stored version is still expectedVersion.
export async function casUpdateNotes(
  scope: TenantContext,
  args: {
    readonly patientId: Id
    readonly visitId: Id
    readonly expectedVersion: number
    readonly notes: VisitNotes
    readonly at: Instant
  },
): Promise<boolean> {
  const updated = await scope.orm
    .update(visits)
    .set({
      ...args.notes,
      version: sql`${visits.version} + 1`,
      updatedAt: args.at,
    })
    .where(
      and(
        eq(visits.clinicId, scope.clinicId),
        eq(visits.patientId, args.patientId),
        eq(visits.id, args.visitId),
        isNull(visits.deletedAt),
        eq(visits.version, args.expectedVersion),
      ),
    )
    .returning({ id: visits.id })
  return updated.length === 1
}

export async function updateVitalsRow(
  scope: TenantContext,
  visitId: Id,
  value: Vitals,
): Promise<void> {
  await scope.orm
    .update(vitals)
    .set(value)
    .where(
      and(eq(vitals.clinicId, scope.clinicId), eq(vitals.visitId, visitId)),
    )
}

export async function replaceDiagnoses(
  scope: TenantContext,
  args: {
    readonly visitId: Id
    readonly items: Diagnosis[]
    readonly ids: Id[]
    readonly at: Instant
  },
): Promise<void> {
  await scope.orm
    .update(visitDiagnoses)
    .set({ deletedAt: args.at, updatedAt: args.at })
    .where(
      and(
        eq(visitDiagnoses.clinicId, scope.clinicId),
        eq(visitDiagnoses.visitId, args.visitId),
        isNull(visitDiagnoses.deletedAt),
      ),
    )
  if (args.items.length === 0) return
  await scope.orm.insert(visitDiagnoses).values(
    args.items.map((item, index) => ({
      id: args.ids[index] ?? "",
      clinicId: scope.clinicId,
      visitId: args.visitId,
      icd10Code: item.icd10Code,
      text: item.text,
      isPrimary: item.isPrimary,
      createdAt: args.at,
      updatedAt: args.at,
    })),
  )
}

export async function insertRevision(
  scope: TenantContext,
  row: {
    readonly id: Id
    readonly visitId: Id
    readonly version: number
    readonly snapshot: Record<string, unknown>
    readonly at: Instant
  },
): Promise<void> {
  await scope.orm.insert(visitRevisions).values({
    id: row.id,
    clinicId: scope.clinicId,
    visitId: row.visitId,
    version: row.version,
    snapshotJson: row.snapshot,
    actorId: scope.userId,
    createdAt: row.at,
  })
}

// Audit carries the field names and version only, never clinical values.
export async function insertVisitAudit(
  scope: TenantContext,
  row: {
    readonly id: Id
    readonly entityId: Id
    readonly action: "create" | "update"
    readonly fields: readonly string[]
    readonly version: number
    readonly at: Instant
  },
): Promise<void> {
  await scope.orm.insert(auditLog).values({
    id: row.id,
    clinicId: scope.clinicId,
    actorId: scope.userId,
    entity: "visit",
    entityId: row.entityId,
    action: row.action,
    diffJson: { fields: [...row.fields], version: row.version },
    createdAt: row.at,
    ip: null,
  })
}
