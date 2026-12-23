import { createHash, randomBytes } from "node:crypto"
import type { Database, Transaction } from "@clinic-os/db/db"
import type { InvitationRole } from "@clinic-os/db/schema/invitations"
import { type Id, idSchema } from "@clinic-os/shared/base"
import { v7 as uuidv7 } from "uuid"
import { z } from "zod"
import { AppError, parseInput } from "../../lib/http.ts"
import type { TenantContext } from "../../lib/tenancy.ts"
import { type AuthConfig, createIdentity, readSession } from "./instance.ts"
import {
  findAuthUserByEmail,
  findAuthUserById,
  insertInviteAudit,
  insertMembership,
  insertProvider,
  insertStaffInvitation,
  type LockedInvitation,
  lockActiveOwner,
  lockClinic,
  lockInvitationByDigest,
  lockMembershipForUser,
  markInvitationUsed,
} from "./invite-repo.ts"

export const INVITATION_ROLES = [
  "doctor",
  "secretary",
  "nurse",
  "accountant",
  "branch_manager",
] as const satisfies readonly InvitationRole[]

export type InviteClock = () => Date | number

export interface IssueStaffInviteInput {
  readonly email: string
  readonly role: InvitationRole
}

export interface IssueStaffInviteResult {
  readonly clinicId: Id
  readonly token: string
  readonly expiresAt: string
}

export interface AcceptStaffInviteInput {
  readonly clinicId: Id
  readonly token: string
  readonly name?: string
  readonly password?: string
}

export interface AcceptStaffInviteResult {
  readonly clinicId: Id
  readonly userId: Id
  readonly role: InvitationRole
}

const INVITE_TTL_MS = 24 * 60 * 60 * 1000
const CANONICAL_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/
const RETRYABLE_CONFLICT_CODES = new Set(["40P01", "40001", "55P03"])
const CONFLICT_CONSTRAINTS = new Set([
  "users_email_key",
  "memberships_clinic_id_user_id_key",
])

function isCanonicalInviteToken(value: string): boolean {
  if (!CANONICAL_TOKEN_PATTERN.test(value)) {
    return false
  }
  const decoded = Buffer.from(value, "base64url")
  return decoded.length === 32 && decoded.toString("base64url") === value
}

const issueInviteSchema = z.strictObject({
  email: z.string().trim().toLowerCase().email().min(3).max(254),
  role: z.enum(INVITATION_ROLES),
})

const acceptInviteSchema = z
  .strictObject({
    clinicId: idSchema,
    token: z.string().refine(isCanonicalInviteToken),
    name: z.string().trim().min(1).max(120).optional(),
    password: z.string().min(12).max(128).optional(),
  })
  .superRefine((value, context) => {
    const hasName = value.name !== undefined
    const hasPassword = value.password !== undefined
    if (hasName !== hasPassword) {
      context.addIssue({
        code: "custom",
        path: [hasName ? "password" : "name"],
      })
    }
  })

function readClock(clock: InviteClock): Date {
  const value = clock()
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) {
    throw new Error("Invalid clock value")
  }
  return date
}

function hashInviteToken(token: string): Buffer {
  return createHash("sha256").update(token, "utf8").digest()
}

function isConflictDbError(error: unknown): boolean {
  const visited = new Set<unknown>()
  let current: unknown = error
  while (
    typeof current === "object" &&
    current !== null &&
    !visited.has(current)
  ) {
    visited.add(current)
    const record = current as {
      code?: unknown
      constraint?: unknown
      constraint_name?: unknown
      message?: unknown
      cause?: unknown
    }
    if (
      typeof record.code === "string" &&
      RETRYABLE_CONFLICT_CODES.has(record.code)
    ) {
      return true
    }
    if (record.code === "23505") {
      const constraint =
        typeof record.constraint === "string"
          ? record.constraint
          : typeof record.constraint_name === "string"
            ? record.constraint_name
            : undefined
      if (constraint !== undefined && CONFLICT_CONSTRAINTS.has(constraint)) {
        return true
      }
      const message = record.message
      if (
        typeof message === "string" &&
        [...CONFLICT_CONSTRAINTS].some((name) => message.includes(name))
      ) {
        return true
      }
    }
    current = record.cause
  }
  return false
}

async function loadValidInvite(
  tx: Transaction,
  clinicId: Id,
  tokenDigest: Buffer,
  now: Date,
): Promise<LockedInvitation> {
  await tx.setRole("clinic_app")
  await tx.setLocal("app.clinic_id", clinicId)

  if (!(await lockClinic(tx.orm, clinicId))) {
    throw new AppError("INVITE_UNAVAILABLE")
  }

  const invite = await lockInvitationByDigest(tx.orm, clinicId, tokenDigest)
  if (
    invite === undefined ||
    invite.usedAt !== null ||
    invite.revokedAt !== null ||
    now.getTime() < Date.parse(invite.createdAt) ||
    now.getTime() >= Date.parse(invite.expiresAt)
  ) {
    throw new AppError("INVITE_UNAVAILABLE")
  }

  if (!(await lockActiveOwner(tx.orm, clinicId, invite.invitedBy))) {
    throw new AppError("INVITE_UNAVAILABLE")
  }

  return invite
}

async function resolveAcceptingIdentity(
  tx: Transaction,
  config: AuthConfig,
  headers: Headers,
  params: {
    readonly email: string
    readonly name: string | undefined
    readonly password: string | undefined
  },
): Promise<{ readonly userId: Id; readonly displayName: string }> {
  await tx.setRole("clinic_auth")
  const existingUser = await findAuthUserByEmail(tx.orm, params.email)
  const session = await readSession(tx, config, headers)

  if (existingUser !== undefined) {
    if (
      session === null ||
      session.userId !== existingUser.id ||
      session.email.trim().toLowerCase() !== params.email
    ) {
      throw new AppError("FORBIDDEN")
    }
    return { userId: existingUser.id, displayName: existingUser.name }
  }

  if (session !== null) {
    throw new AppError("FORBIDDEN")
  }
  if (params.name === undefined || params.password === undefined) {
    throw new AppError("VALIDATION_ERROR", [
      { path: "body.name", code: "invalid_type" },
      { path: "body.password", code: "invalid_type" },
    ])
  }

  const created = await createIdentity(tx, config, {
    name: params.name,
    email: params.email,
    password: params.password,
  })
  const createdUser = await findAuthUserById(tx.orm, created.id)
  if (createdUser === undefined) {
    throw new Error("Created identity was not found")
  }
  return { userId: createdUser.id, displayName: createdUser.name }
}

async function applyInviteMembership(
  tx: Transaction,
  params: {
    readonly clinicId: Id
    readonly invite: LockedInvitation
    readonly userId: Id
    readonly displayName: string
    readonly nowIso: string
  },
): Promise<void> {
  await tx.setRole("clinic_app")
  await tx.setLocal("app.clinic_id", params.clinicId)

  const existingMembership = await lockMembershipForUser(
    tx.orm,
    params.clinicId,
    params.userId,
  )
  if (existingMembership !== undefined) {
    if (
      !existingMembership.active ||
      existingMembership.deletedAt !== null ||
      existingMembership.role !== params.invite.role
    ) {
      throw new AppError("CONFLICT")
    }
  } else {
    const membershipId = uuidv7()
    await insertMembership(tx.orm, {
      id: membershipId,
      clinicId: params.clinicId,
      userId: params.userId,
      role: params.invite.role,
      createdAt: params.nowIso,
    })
    if (params.invite.role === "doctor") {
      await insertProvider(tx.orm, {
        id: uuidv7(),
        clinicId: params.clinicId,
        userId: params.userId,
        displayName: params.displayName,
        createdAt: params.nowIso,
      })
    }
    await insertInviteAudit(tx.orm, {
      id: uuidv7(),
      clinicId: params.clinicId,
      actorId: params.userId,
      entity: "membership",
      entityId: membershipId,
      role: params.invite.role,
      createdAt: params.nowIso,
    })
  }

  const consumed = await markInvitationUsed(
    tx.orm,
    params.clinicId,
    params.invite.id,
    params.nowIso,
  )
  if (!consumed) {
    throw new AppError("INVITE_UNAVAILABLE")
  }
}

export async function issueStaffInvite(
  scope: TenantContext,
  input: unknown,
  clock: InviteClock = () => new Date(),
): Promise<IssueStaffInviteResult> {
  if (scope.role !== "owner") {
    throw new AppError("FORBIDDEN")
  }

  const parsed = parseInput(issueInviteSchema, input, "body")
  const now = readClock(clock)
  const issuedAt = now.toISOString()
  const expiresAt = new Date(now.getTime() + INVITE_TTL_MS).toISOString()
  const token = randomBytes(32).toString("base64url")
  const tokenDigest = hashInviteToken(token)
  const invitationId = uuidv7()

  await insertStaffInvitation(scope.orm, {
    id: invitationId,
    clinicId: scope.clinicId,
    invitedBy: scope.userId,
    email: parsed.email,
    role: parsed.role,
    tokenDigest,
    createdAt: issuedAt,
    expiresAt,
  })
  await insertInviteAudit(scope.orm, {
    id: uuidv7(),
    clinicId: scope.clinicId,
    actorId: scope.userId,
    entity: "staff_invitation",
    entityId: invitationId,
    role: parsed.role,
    createdAt: issuedAt,
  })

  return {
    clinicId: scope.clinicId,
    token,
    expiresAt,
  }
}

export async function acceptStaffInvite(
  database: Database,
  config: AuthConfig,
  input: unknown,
  headers: Headers,
  clock: InviteClock = () => new Date(),
): Promise<AcceptStaffInviteResult> {
  const parsed = parseInput(acceptInviteSchema, input, "body")
  const now = readClock(clock)
  const nowIso = now.toISOString()
  const tokenDigest = hashInviteToken(parsed.token)

  try {
    return await database.transaction(async (tx) => {
      const invite = await loadValidInvite(
        tx,
        parsed.clinicId,
        tokenDigest,
        now,
      )
      const identity = await resolveAcceptingIdentity(tx, config, headers, {
        email: invite.email,
        name: parsed.name,
        password: parsed.password,
      })
      await applyInviteMembership(tx, {
        clinicId: parsed.clinicId,
        invite,
        userId: identity.userId,
        displayName: identity.displayName,
        nowIso,
      })

      return {
        clinicId: parsed.clinicId,
        userId: identity.userId,
        role: invite.role,
      }
    })
  } catch (error) {
    if (isConflictDbError(error)) {
      throw new AppError("CONFLICT")
    }
    throw error
  }
}
