import { auditLog } from "@clinic-os/db/schema/audit"
import {
  type InvitationRole,
  staffInvitations,
} from "@clinic-os/db/schema/invitations"
import { clinics } from "@clinic-os/db/schema/locations"
import {
  type MembershipRole,
  memberships,
  providers,
  users,
} from "@clinic-os/db/schema/staff"
import { and, eq, isNull } from "drizzle-orm"
import type { PgRemoteDatabase } from "drizzle-orm/pg-proxy"

export interface NewInvitationRow {
  readonly id: string
  readonly clinicId: string
  readonly invitedBy: string
  readonly email: string
  readonly role: InvitationRole
  readonly tokenDigest: Buffer
  readonly createdAt: string
  readonly expiresAt: string
}

export interface LockedInvitation {
  readonly id: string
  readonly email: string
  readonly role: InvitationRole
  readonly invitedBy: string
  readonly createdAt: string
  readonly expiresAt: string
  readonly usedAt: string | null
  readonly revokedAt: string | null
}

export interface AuthUserRecord {
  readonly id: string
  readonly email: string
  readonly name: string
}

export interface ExistingMembership {
  readonly id: string
  readonly role: MembershipRole
  readonly active: boolean
  readonly deletedAt: string | null
}

export interface InviteAuditRow {
  readonly id: string
  readonly clinicId: string
  readonly actorId: string
  readonly entity: "staff_invitation" | "membership"
  readonly entityId: string
  readonly role: InvitationRole
  readonly createdAt: string
}

export async function insertStaffInvitation(
  orm: PgRemoteDatabase,
  row: NewInvitationRow,
): Promise<void> {
  await orm.insert(staffInvitations).values({
    id: row.id,
    clinicId: row.clinicId,
    createdAt: row.createdAt,
    updatedAt: row.createdAt,
    invitedBy: row.invitedBy,
    email: row.email,
    role: row.role,
    tokenDigest: row.tokenDigest,
    expiresAt: row.expiresAt,
  })
}

export async function insertInviteAudit(
  orm: PgRemoteDatabase,
  row: InviteAuditRow,
): Promise<void> {
  await orm.insert(auditLog).values({
    id: row.id,
    clinicId: row.clinicId,
    createdAt: row.createdAt,
    actorId: row.actorId,
    entity: row.entity,
    entityId: row.entityId,
    action: "create",
    diffJson: { role: row.role },
  })
}

export async function lockClinic(
  orm: PgRemoteDatabase,
  clinicId: string,
): Promise<boolean> {
  const [clinic] = await orm
    .select({ id: clinics.id })
    .from(clinics)
    .where(and(eq(clinics.id, clinicId), isNull(clinics.deletedAt)))
    .limit(1)
    .for("update")

  return clinic !== undefined
}

export async function lockInvitationByDigest(
  orm: PgRemoteDatabase,
  clinicId: string,
  tokenDigest: Buffer,
): Promise<LockedInvitation | undefined> {
  const [invite] = await orm
    .select({
      id: staffInvitations.id,
      email: staffInvitations.email,
      role: staffInvitations.role,
      invitedBy: staffInvitations.invitedBy,
      createdAt: staffInvitations.createdAt,
      expiresAt: staffInvitations.expiresAt,
      usedAt: staffInvitations.usedAt,
      revokedAt: staffInvitations.revokedAt,
    })
    .from(staffInvitations)
    .where(
      and(
        eq(staffInvitations.clinicId, clinicId),
        eq(staffInvitations.tokenDigest, tokenDigest),
        isNull(staffInvitations.deletedAt),
      ),
    )
    .limit(1)
    .for("update")

  return invite
}

export async function lockActiveOwner(
  orm: PgRemoteDatabase,
  clinicId: string,
  userId: string,
): Promise<boolean> {
  const [owner] = await orm
    .select({ id: memberships.id })
    .from(memberships)
    .where(
      and(
        eq(memberships.clinicId, clinicId),
        eq(memberships.userId, userId),
        eq(memberships.role, "owner"),
        eq(memberships.active, true),
        isNull(memberships.deletedAt),
      ),
    )
    .limit(1)
    .for("share")

  return owner !== undefined
}

export async function findAuthUserByEmail(
  orm: PgRemoteDatabase,
  email: string,
): Promise<AuthUserRecord | undefined> {
  const [user] = await orm
    .select({
      id: users.id,
      email: users.email,
      name: users.name,
    })
    .from(users)
    .where(eq(users.email, email))
    .limit(1)
    .for("share")

  return user
}

export async function findAuthUserById(
  orm: PgRemoteDatabase,
  userId: string,
): Promise<{ readonly id: string; readonly name: string } | undefined> {
  const [user] = await orm
    .select({
      id: users.id,
      name: users.name,
    })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1)

  return user
}

export async function lockMembershipForUser(
  orm: PgRemoteDatabase,
  clinicId: string,
  userId: string,
): Promise<ExistingMembership | undefined> {
  const [membership] = await orm
    .select({
      id: memberships.id,
      role: memberships.role,
      active: memberships.active,
      deletedAt: memberships.deletedAt,
    })
    .from(memberships)
    .where(
      and(eq(memberships.clinicId, clinicId), eq(memberships.userId, userId)),
    )
    .limit(1)
    .for("update")

  return membership
}

export async function insertMembership(
  orm: PgRemoteDatabase,
  row: {
    readonly id: string
    readonly clinicId: string
    readonly userId: string
    readonly role: InvitationRole
    readonly createdAt: string
  },
): Promise<void> {
  await orm.insert(memberships).values({
    id: row.id,
    clinicId: row.clinicId,
    createdAt: row.createdAt,
    updatedAt: row.createdAt,
    userId: row.userId,
    role: row.role,
    active: true,
  })
}

export async function insertProvider(
  orm: PgRemoteDatabase,
  row: {
    readonly id: string
    readonly clinicId: string
    readonly userId: string
    readonly displayName: string
    readonly createdAt: string
  },
): Promise<void> {
  await orm.insert(providers).values({
    id: row.id,
    clinicId: row.clinicId,
    createdAt: row.createdAt,
    updatedAt: row.createdAt,
    userId: row.userId,
    displayName: row.displayName,
  })
}

export async function markInvitationUsed(
  orm: PgRemoteDatabase,
  clinicId: string,
  invitationId: string,
  usedAt: string,
): Promise<boolean> {
  const updated = await orm
    .update(staffInvitations)
    .set({ usedAt, updatedAt: usedAt })
    .where(
      and(
        eq(staffInvitations.clinicId, clinicId),
        eq(staffInvitations.id, invitationId),
        isNull(staffInvitations.usedAt),
        isNull(staffInvitations.revokedAt),
        isNull(staffInvitations.deletedAt),
      ),
    )
    .returning({ id: staffInvitations.id })

  return updated.length === 1
}
