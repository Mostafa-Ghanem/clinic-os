import { auditLog } from "@clinic-os/db/schema/audit"
import { branches, clinics, rooms } from "@clinic-os/db/schema/locations"
import { memberships, providers } from "@clinic-os/db/schema/staff"
import type { Id, Instant } from "@clinic-os/shared/base"
import { and, asc, eq, isNull } from "drizzle-orm"
import type { TenantContext } from "../../lib/tenancy.ts"

export type RoomKind = "consultation" | "procedure" | "other"

export interface ClinicRow {
  readonly id: Id
  readonly name: string
  readonly updatedAt: Instant
}

export interface BranchRow {
  readonly id: Id
  readonly name: string
  readonly address: string | null
  readonly phone: string | null
  readonly updatedAt: Instant
}

export interface RoomRow {
  readonly id: Id
  readonly branchId: Id
  readonly name: string
  readonly kind: RoomKind
  readonly updatedAt: Instant
}

export interface ProviderRow {
  readonly id: Id
  readonly displayName: string
  readonly specialtyCode: string | null
  readonly licenseNo: string | null
  readonly updatedAt: Instant
}

export interface AuditWrite {
  readonly id: Id
  readonly entity: "clinic" | "branch" | "room" | "provider"
  readonly entityId: Id
  readonly action: "create" | "update"
  readonly fields: readonly string[]
  readonly createdAt: Instant
}

// Postgres returns timestamptz as "YYYY-MM-DD HH:MM:SS.ffffff+00". Normalize it
// to a UTC ISO instant, as the services repo does.
export function toUtcInstant(value: string): Instant {
  const normalized = value.replace(" ", "T").replace(/([+-][0-9]{2})$/, "$1:00")
  const parsed = new Date(normalized)
  if (Number.isNaN(parsed.getTime())) {
    throw new Error("Invalid database timestamp")
  }
  return parsed.toISOString()
}

export async function readClinic(
  scope: TenantContext,
): Promise<ClinicRow | undefined> {
  const [row] = await scope.orm
    .select({
      id: clinics.id,
      name: clinics.name,
      updatedAt: clinics.updatedAt,
    })
    .from(clinics)
    .where(and(eq(clinics.id, scope.clinicId), isNull(clinics.deletedAt)))
    .limit(1)
  if (row === undefined) return undefined
  return { ...row, updatedAt: toUtcInstant(row.updatedAt) }
}

export async function lockClinic(
  scope: TenantContext,
): Promise<ClinicRow | undefined> {
  const [row] = await scope.orm
    .select({
      id: clinics.id,
      name: clinics.name,
      updatedAt: clinics.updatedAt,
    })
    .from(clinics)
    .where(and(eq(clinics.id, scope.clinicId), isNull(clinics.deletedAt)))
    .limit(1)
    .for("update")
  if (row === undefined) return undefined
  return { ...row, updatedAt: toUtcInstant(row.updatedAt) }
}

export async function updateClinicName(
  scope: TenantContext,
  name: string,
  now: Instant,
): Promise<ClinicRow | undefined> {
  const [row] = await scope.orm
    .update(clinics)
    .set({ name, updatedAt: now })
    .where(and(eq(clinics.id, scope.clinicId), isNull(clinics.deletedAt)))
    .returning({
      id: clinics.id,
      name: clinics.name,
      updatedAt: clinics.updatedAt,
    })
  if (row === undefined) return undefined
  return { ...row, updatedAt: toUtcInstant(row.updatedAt) }
}

export async function listActiveBranches(
  scope: TenantContext,
): Promise<BranchRow[]> {
  const rows = await scope.orm
    .select({
      id: branches.id,
      name: branches.name,
      address: branches.address,
      phone: branches.phone,
      updatedAt: branches.updatedAt,
    })
    .from(branches)
    .where(
      and(eq(branches.clinicId, scope.clinicId), isNull(branches.deletedAt)),
    )
    .orderBy(asc(branches.id))
  return rows.map((row) => ({ ...row, updatedAt: toUtcInstant(row.updatedAt) }))
}

export async function findActiveBranch(
  scope: TenantContext,
  id: Id,
  lock: boolean,
): Promise<BranchRow | undefined> {
  const query = scope.orm
    .select({
      id: branches.id,
      name: branches.name,
      address: branches.address,
      phone: branches.phone,
      updatedAt: branches.updatedAt,
    })
    .from(branches)
    .where(
      and(
        eq(branches.clinicId, scope.clinicId),
        eq(branches.id, id),
        isNull(branches.deletedAt),
      ),
    )
    .limit(1)
  const [row] = lock ? await query.for("update") : await query
  if (row === undefined) return undefined
  return { ...row, updatedAt: toUtcInstant(row.updatedAt) }
}

export async function insertBranch(
  scope: TenantContext,
  row: {
    id: Id
    name: string
    address: string | null
    phone: string | null
    now: Instant
  },
): Promise<BranchRow> {
  const [inserted] = await scope.orm
    .insert(branches)
    .values({
      id: row.id,
      clinicId: scope.clinicId,
      name: row.name,
      address: row.address,
      phone: row.phone,
      createdAt: row.now,
      updatedAt: row.now,
    })
    .returning({
      id: branches.id,
      name: branches.name,
      address: branches.address,
      phone: branches.phone,
      updatedAt: branches.updatedAt,
    })
  if (inserted === undefined) throw new Error("Failed to insert branch")
  return { ...inserted, updatedAt: toUtcInstant(inserted.updatedAt) }
}

export async function updateBranch(
  scope: TenantContext,
  id: Id,
  changes: {
    name?: string
    address?: string | null
    phone?: string | null
    updatedAt: Instant
  },
): Promise<BranchRow | undefined> {
  const [row] = await scope.orm
    .update(branches)
    .set(changes)
    .where(
      and(
        eq(branches.clinicId, scope.clinicId),
        eq(branches.id, id),
        isNull(branches.deletedAt),
      ),
    )
    .returning({
      id: branches.id,
      name: branches.name,
      address: branches.address,
      phone: branches.phone,
      updatedAt: branches.updatedAt,
    })
  if (row === undefined) return undefined
  return { ...row, updatedAt: toUtcInstant(row.updatedAt) }
}

export async function listActiveRooms(
  scope: TenantContext,
): Promise<RoomRow[]> {
  const rows = await scope.orm
    .select({
      id: rooms.id,
      branchId: rooms.branchId,
      name: rooms.name,
      kind: rooms.kind,
      updatedAt: rooms.updatedAt,
    })
    .from(rooms)
    .where(and(eq(rooms.clinicId, scope.clinicId), isNull(rooms.deletedAt)))
    .orderBy(asc(rooms.id))
  return rows.map((row) => ({ ...row, updatedAt: toUtcInstant(row.updatedAt) }))
}

export async function findActiveRoom(
  scope: TenantContext,
  id: Id,
  lock: boolean,
): Promise<RoomRow | undefined> {
  const query = scope.orm
    .select({
      id: rooms.id,
      branchId: rooms.branchId,
      name: rooms.name,
      kind: rooms.kind,
      updatedAt: rooms.updatedAt,
    })
    .from(rooms)
    .where(
      and(
        eq(rooms.clinicId, scope.clinicId),
        eq(rooms.id, id),
        isNull(rooms.deletedAt),
      ),
    )
    .limit(1)
  const [row] = lock ? await query.for("update") : await query
  if (row === undefined) return undefined
  return { ...row, updatedAt: toUtcInstant(row.updatedAt) }
}

export async function insertRoom(
  scope: TenantContext,
  row: {
    id: Id
    branchId: Id
    name: string
    kind: RoomKind
    now: Instant
  },
): Promise<RoomRow> {
  const [inserted] = await scope.orm
    .insert(rooms)
    .values({
      id: row.id,
      clinicId: scope.clinicId,
      branchId: row.branchId,
      name: row.name,
      kind: row.kind,
      createdAt: row.now,
      updatedAt: row.now,
    })
    .returning({
      id: rooms.id,
      branchId: rooms.branchId,
      name: rooms.name,
      kind: rooms.kind,
      updatedAt: rooms.updatedAt,
    })
  if (inserted === undefined) throw new Error("Failed to insert room")
  return { ...inserted, updatedAt: toUtcInstant(inserted.updatedAt) }
}

// The patch carries name and kind only. The branch stays fixed.
export async function updateRoom(
  scope: TenantContext,
  id: Id,
  changes: { name?: string; kind?: RoomKind; updatedAt: Instant },
): Promise<RoomRow | undefined> {
  const [row] = await scope.orm
    .update(rooms)
    .set(changes)
    .where(
      and(
        eq(rooms.clinicId, scope.clinicId),
        eq(rooms.id, id),
        isNull(rooms.deletedAt),
      ),
    )
    .returning({
      id: rooms.id,
      branchId: rooms.branchId,
      name: rooms.name,
      kind: rooms.kind,
      updatedAt: rooms.updatedAt,
    })
  if (row === undefined) return undefined
  return { ...row, updatedAt: toUtcInstant(row.updatedAt) }
}

// Active providers are those whose membership is active and not deleted.
export async function listActiveProviders(
  scope: TenantContext,
): Promise<ProviderRow[]> {
  const rows = await scope.orm
    .select({
      id: providers.id,
      displayName: providers.displayName,
      specialtyCode: providers.specialtyCode,
      licenseNo: providers.licenseNo,
      updatedAt: providers.updatedAt,
    })
    .from(providers)
    .innerJoin(
      memberships,
      and(
        eq(memberships.clinicId, providers.clinicId),
        eq(memberships.userId, providers.userId),
      ),
    )
    .where(
      and(
        eq(providers.clinicId, scope.clinicId),
        isNull(providers.deletedAt),
        eq(memberships.active, true),
        isNull(memberships.deletedAt),
      ),
    )
    .orderBy(asc(providers.id))
  return rows.map((row) => ({ ...row, updatedAt: toUtcInstant(row.updatedAt) }))
}

export async function findActiveProvider(
  scope: TenantContext,
  id: Id,
): Promise<ProviderRow | undefined> {
  const [row] = await scope.orm
    .select({
      id: providers.id,
      displayName: providers.displayName,
      specialtyCode: providers.specialtyCode,
      licenseNo: providers.licenseNo,
      updatedAt: providers.updatedAt,
    })
    .from(providers)
    .innerJoin(
      memberships,
      and(
        eq(memberships.clinicId, providers.clinicId),
        eq(memberships.userId, providers.userId),
      ),
    )
    .where(
      and(
        eq(providers.clinicId, scope.clinicId),
        eq(providers.id, id),
        isNull(providers.deletedAt),
        eq(memberships.active, true),
        isNull(memberships.deletedAt),
      ),
    )
    .limit(1)
    .for("update")
  if (row === undefined) return undefined
  return { ...row, updatedAt: toUtcInstant(row.updatedAt) }
}

export async function updateProvider(
  scope: TenantContext,
  id: Id,
  changes: {
    displayName?: string
    specialtyCode?: string | null
    licenseNo?: string | null
    updatedAt: Instant
  },
): Promise<ProviderRow | undefined> {
  const [row] = await scope.orm
    .update(providers)
    .set(changes)
    .where(
      and(
        eq(providers.clinicId, scope.clinicId),
        eq(providers.id, id),
        isNull(providers.deletedAt),
      ),
    )
    .returning({
      id: providers.id,
      displayName: providers.displayName,
      specialtyCode: providers.specialtyCode,
      licenseNo: providers.licenseNo,
      updatedAt: providers.updatedAt,
    })
  if (row === undefined) return undefined
  return { ...row, updatedAt: toUtcInstant(row.updatedAt) }
}

// Audit keys are field names only. No names, addresses, phones, or codes.
export async function writeAudit(
  scope: TenantContext,
  event: AuditWrite,
): Promise<void> {
  await scope.orm.insert(auditLog).values({
    id: event.id,
    clinicId: scope.clinicId,
    actorId: scope.userId,
    entity: event.entity,
    entityId: event.entityId,
    action: event.action,
    diffJson: { fields: [...event.fields] },
    createdAt: event.createdAt,
  })
}
