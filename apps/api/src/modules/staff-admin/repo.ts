import type { Database } from "@clinic-os/db/db"
import { auditLog } from "@clinic-os/db/schema/audit"
import {
  type MembershipRole,
  memberships,
  providers,
  users,
} from "@clinic-os/db/schema/staff"
import type { Id, Instant } from "@clinic-os/shared/base"
import { and, asc, count, eq, inArray, isNull } from "drizzle-orm"
import type { TenantContext } from "../../lib/tenancy.ts"

export interface MembershipRow {
  readonly membershipId: Id
  readonly userId: Id
  readonly role: MembershipRole
  readonly active: boolean
}

export interface DirectoryRow {
  readonly userId: Id
  readonly active: boolean
}

export interface ProviderLookup {
  readonly id: Id
  readonly displayName: string
  readonly deleted: boolean
}

export interface AuditWrite {
  readonly id: Id
  readonly entity: "membership" | "provider"
  readonly entityId: Id
  readonly action: "create" | "update" | "status_change"
  readonly diffJson: Record<string, unknown>
  readonly createdAt: Instant
}

const membershipColumns = {
  membershipId: memberships.id,
  userId: memberships.userId,
  role: memberships.role,
  active: memberships.active,
}

// Soft-deleted memberships are not listed. Each query is tenant-filtered.
function liveMemberships(scope: TenantContext) {
  return and(
    eq(memberships.clinicId, scope.clinicId),
    isNull(memberships.deletedAt),
  )
}

export async function countStaff(scope: TenantContext): Promise<number> {
  const [row] = await scope.orm
    .select({ total: count() })
    .from(memberships)
    .where(liveMemberships(scope))
  return Number(row?.total ?? 0)
}

export async function listStaff(
  scope: TenantContext,
  page: { readonly limit: number; readonly offset: number },
): Promise<MembershipRow[]> {
  return scope.orm
    .select(membershipColumns)
    .from(memberships)
    .where(liveMemberships(scope))
    .orderBy(asc(memberships.id))
    .limit(page.limit)
    .offset(page.offset)
}

export async function listDirectory(
  scope: TenantContext,
): Promise<DirectoryRow[]> {
  return scope.orm
    .select({ userId: memberships.userId, active: memberships.active })
    .from(memberships)
    .where(liveMemberships(scope))
    .orderBy(asc(memberships.userId))
}

// Takes the membership row lock before any role or status decision.
export async function lockMembership(
  scope: TenantContext,
  membershipId: Id,
): Promise<MembershipRow | undefined> {
  const [row] = await scope.orm
    .select(membershipColumns)
    .from(memberships)
    .where(and(liveMemberships(scope), eq(memberships.id, membershipId)))
    .limit(1)
    .for("update")
  return row
}

export async function updateMembership(
  scope: TenantContext,
  membershipId: Id,
  changes: {
    readonly role?: MembershipRole
    readonly active?: boolean
    readonly updatedAt: Instant
  },
): Promise<void> {
  await scope.orm
    .update(memberships)
    .set(changes)
    .where(and(liveMemberships(scope), eq(memberships.id, membershipId)))
}

export async function findProviderForUser(
  scope: TenantContext,
  userId: Id,
): Promise<ProviderLookup | undefined> {
  const [row] = await scope.orm
    .select({
      id: providers.id,
      displayName: providers.displayName,
      deletedAt: providers.deletedAt,
    })
    .from(providers)
    .where(
      and(eq(providers.clinicId, scope.clinicId), eq(providers.userId, userId)),
    )
    .limit(1)
    .for("update")
  if (row === undefined) return undefined
  return {
    id: row.id,
    displayName: row.displayName,
    deleted: row.deletedAt !== null,
  }
}

export async function insertProvider(
  scope: TenantContext,
  row: {
    readonly id: Id
    readonly userId: Id
    readonly displayName: string
    readonly now: Instant
  },
): Promise<void> {
  await scope.orm.insert(providers).values({
    id: row.id,
    clinicId: scope.clinicId,
    userId: row.userId,
    displayName: row.displayName,
    createdAt: row.now,
    updatedAt: row.now,
  })
}

// Reviving a soft-deleted profile clears deletedAt in the same write.
export async function renameProvider(
  scope: TenantContext,
  providerId: Id,
  displayName: string,
  now: Instant,
): Promise<void> {
  await scope.orm
    .update(providers)
    .set({ displayName, deletedAt: null, updatedAt: now })
    .where(
      and(eq(providers.clinicId, scope.clinicId), eq(providers.id, providerId)),
    )
}

// Facts only: entity, id, action and field or role names. No names or contacts.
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
    diffJson: event.diffJson,
    createdAt: event.createdAt,
  })
}

// Runs after every tenant transaction has finished. clinic_app cannot read
// users, so this separate clinic_auth transaction selects only id and name.
export async function readUserNames(
  database: Database,
  userIds: readonly Id[],
): Promise<ReadonlyMap<Id, string>> {
  if (userIds.length === 0) return new Map()
  return database.transaction(async (tx) => {
    await tx.setRole("clinic_auth")
    const rows = await tx.orm
      .select({ id: users.id, name: users.name })
      .from(users)
      .where(inArray(users.id, [...userIds]))
    return new Map(rows.map((row) => [row.id, row.name] as const))
  })
}
