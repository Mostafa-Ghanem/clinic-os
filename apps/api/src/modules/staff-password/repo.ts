import { auditLog } from "@clinic-os/db/schema/audit"
import { accounts, sessions } from "@clinic-os/db/schema/auth"
import {
  type MembershipRole,
  memberships,
  staffPasswordResets,
  users,
} from "@clinic-os/db/schema/staff"
import { and, asc, eq, gt, inArray, isNull } from "drizzle-orm"
import type { PgRemoteDatabase } from "drizzle-orm/pg-proxy"

export interface ResetRow {
  readonly id: string
  readonly clinicId: string
  readonly userId: string
  readonly issuedBy: string
  readonly expiresAt: string
}

export interface MembershipRow {
  readonly id: string
  readonly userId: string
  readonly role: MembershipRole
  readonly active: boolean
  readonly deletedAt: string | null
}

// Reads the credential row for the user. Callers lock it with FOR UPDATE.
export async function lockCredentialAccount(
  orm: PgRemoteDatabase,
  userId: string,
): Promise<
  { readonly id: string; readonly password: string | null } | undefined
> {
  const [row] = await orm
    .select({ id: accounts.id, password: accounts.password })
    .from(accounts)
    .where(
      and(eq(accounts.userId, userId), eq(accounts.providerId, "credential")),
    )
    .limit(1)
    .for("update")
  return row
}

export async function setCredentialPassword(
  orm: PgRemoteDatabase,
  userId: string,
  hash: string,
): Promise<void> {
  await orm
    .update(accounts)
    .set({ password: hash })
    .where(
      and(eq(accounts.userId, userId), eq(accounts.providerId, "credential")),
    )
}

export async function deleteSessionsForUser(
  orm: PgRemoteDatabase,
  userId: string,
): Promise<void> {
  await orm.delete(sessions).where(eq(sessions.userId, userId))
}

export async function findUserBinding(
  orm: PgRemoteDatabase,
  userId: string,
): Promise<{ readonly managedClinicId: string | null } | undefined> {
  const [row] = await orm
    .select({ managedClinicId: users.managedClinicId })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1)
  return row
}

export async function findMembershipById(
  orm: PgRemoteDatabase,
  clinicId: string,
  membershipId: string,
): Promise<MembershipRow | undefined> {
  const [row] = await orm
    .select({
      id: memberships.id,
      userId: memberships.userId,
      role: memberships.role,
      active: memberships.active,
      deletedAt: memberships.deletedAt,
    })
    .from(memberships)
    .where(
      and(eq(memberships.clinicId, clinicId), eq(memberships.id, membershipId)),
    )
    .limit(1)
  return row
}

// Locks the membership rows of the given users in ascending UUID order.
export async function lockMembershipsOrdered(
  orm: PgRemoteDatabase,
  clinicId: string,
  userIds: readonly string[],
): Promise<MembershipRow[]> {
  const rows = await orm
    .select({
      id: memberships.id,
      userId: memberships.userId,
      role: memberships.role,
      active: memberships.active,
      deletedAt: memberships.deletedAt,
    })
    .from(memberships)
    .where(
      and(
        eq(memberships.clinicId, clinicId),
        inArray(memberships.userId, [...userIds]),
      ),
    )
    .orderBy(asc(memberships.userId))
    .for("update")
  return rows
}

export async function revokeLiveResets(
  orm: PgRemoteDatabase,
  clinicId: string,
  userId: string,
  now: string,
): Promise<void> {
  await orm
    .update(staffPasswordResets)
    .set({ revokedAt: now })
    .where(
      and(
        eq(staffPasswordResets.clinicId, clinicId),
        eq(staffPasswordResets.userId, userId),
        isNull(staffPasswordResets.consumedAt),
        isNull(staffPasswordResets.revokedAt),
      ),
    )
}

export async function insertReset(
  orm: PgRemoteDatabase,
  row: {
    readonly id: string
    readonly clinicId: string
    readonly userId: string
    readonly issuedBy: string
    readonly tokenDigest: Buffer
    readonly createdAt: string
    readonly expiresAt: string
  },
): Promise<void> {
  await orm.insert(staffPasswordResets).values(row)
}

// Auth role lookup by digest. Only a live row is returned.
export async function findLiveResetByDigest(
  orm: PgRemoteDatabase,
  tokenDigest: Buffer,
  now: string,
): Promise<ResetRow | undefined> {
  const [row] = await orm
    .select({
      id: staffPasswordResets.id,
      clinicId: staffPasswordResets.clinicId,
      userId: staffPasswordResets.userId,
      issuedBy: staffPasswordResets.issuedBy,
      expiresAt: staffPasswordResets.expiresAt,
    })
    .from(staffPasswordResets)
    .where(
      and(
        eq(staffPasswordResets.tokenDigest, tokenDigest),
        isNull(staffPasswordResets.consumedAt),
        isNull(staffPasswordResets.revokedAt),
        gt(staffPasswordResets.expiresAt, now),
      ),
    )
    .limit(1)
  return row
}

// Locks the reset row and checks that it is still live at the given instant.
export async function lockLiveReset(
  orm: PgRemoteDatabase,
  id: string,
  now: string,
): Promise<ResetRow | undefined> {
  const [row] = await orm
    .select({
      id: staffPasswordResets.id,
      clinicId: staffPasswordResets.clinicId,
      userId: staffPasswordResets.userId,
      issuedBy: staffPasswordResets.issuedBy,
      expiresAt: staffPasswordResets.expiresAt,
    })
    .from(staffPasswordResets)
    .where(
      and(
        eq(staffPasswordResets.id, id),
        isNull(staffPasswordResets.consumedAt),
        isNull(staffPasswordResets.revokedAt),
        gt(staffPasswordResets.expiresAt, now),
      ),
    )
    .limit(1)
    .for("update")
  return row
}

export async function markResetConsumed(
  orm: PgRemoteDatabase,
  id: string,
  now: string,
): Promise<boolean> {
  const rows = await orm
    .update(staffPasswordResets)
    .set({ consumedAt: now })
    .where(
      and(
        eq(staffPasswordResets.id, id),
        isNull(staffPasswordResets.consumedAt),
      ),
    )
    .returning({ id: staffPasswordResets.id })
  return rows.length === 1
}

export async function insertAudit(
  orm: PgRemoteDatabase,
  row: {
    readonly id: string
    readonly clinicId: string
    readonly actorId: string | null
    readonly entityId: string
    readonly action: "create" | "update"
    readonly createdAt: string
  },
): Promise<void> {
  await orm.insert(auditLog).values({
    id: row.id,
    clinicId: row.clinicId,
    actorId: row.actorId,
    entity: "staff_password_reset",
    entityId: row.entityId,
    action: row.action,
    diffJson: {},
    createdAt: row.createdAt,
  })
}

// Operator path: runs on the privileged operator connection, not a clinic role.
export async function countActiveOwnerships(
  orm: PgRemoteDatabase,
  userId: string,
): Promise<number> {
  const rows = await orm
    .select({ id: memberships.id })
    .from(memberships)
    .where(
      and(
        eq(memberships.userId, userId),
        eq(memberships.role, "owner"),
        eq(memberships.active, true),
        isNull(memberships.deletedAt),
      ),
    )
  return rows.length
}

export async function findActorMembership(
  orm: PgRemoteDatabase,
  clinicId: string,
  userId: string,
): Promise<MembershipRow | undefined> {
  const [row] = await orm
    .select({
      id: memberships.id,
      userId: memberships.userId,
      role: memberships.role,
      active: memberships.active,
      deletedAt: memberships.deletedAt,
    })
    .from(memberships)
    .where(
      and(eq(memberships.clinicId, clinicId), eq(memberships.userId, userId)),
    )
    .limit(1)
  return row
}
