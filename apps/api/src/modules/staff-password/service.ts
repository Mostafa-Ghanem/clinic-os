import { createHash, randomBytes } from "node:crypto"
import type { Database } from "@clinic-os/db/db"
import type { Id, Instant } from "@clinic-os/shared/base"
import { hasPermission } from "@clinic-os/shared/permissions"
import { hashPassword, verifyPassword } from "better-auth/crypto"
import { AppError } from "../../lib/http.ts"
import { type AuthConfig, readSession } from "../auth/instance.ts"
import {
  clearPasswordChangeCount,
  countCredentialAttempt,
  PASSWORD_CHANGE_LIMIT,
  RESET_ADDRESS_LIMIT,
} from "../auth/sign-in-limit.ts"
import {
  deleteSessionsForUser,
  findActorMembership,
  findLiveResetByDigest,
  findMembershipById,
  findUserBinding,
  insertAudit,
  insertReset,
  lockCredentialAccount,
  lockLiveReset,
  lockMembershipsOrdered,
  type MembershipRow,
  markResetConsumed,
  revokeLiveResets,
  setCredentialPassword,
} from "./repo.ts"

export const RESET_TTL_MS = 30 * 60 * 1000
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/

export interface StaffPasswordDeps {
  readonly clock: () => Date
  readonly newId: () => Id
}

// Test seam: lets a test fail the transaction after the token is consumed.
export interface ConsumeHooks {
  readonly afterConsume?: () => void
}

export interface IssuedReset {
  readonly resetPath: string
  readonly expiresAt: Instant
}

function digestOf(token: string): Buffer {
  return createHash("sha256").update(token, "utf8").digest()
}

function isLiveMember(
  row: MembershipRow | undefined,
  role: "owner" | "nonowner",
): boolean {
  if (row === undefined || !row.active || row.deletedAt !== null) return false
  return role === "owner" ? row.role === "owner" : row.role !== "owner"
}

// Own change: the current password must verify. Every session of the user is revoked after the update.
// Each attempt is counted per user account in its own committed transaction
// before the password is checked. The sixth attempt in 15 minutes is refused
// with RATE_LIMITED even when the password is right. A wrong password keeps
// its count because the count commits before the rejection is thrown.
export async function changeOwnPassword(
  database: Database,
  config: AuthConfig,
  headers: Headers,
  input: { readonly currentPassword: string; readonly newPassword: string },
  deps: StaffPasswordDeps,
): Promise<void> {
  const userId = await database.transaction(async (tx) => {
    await tx.setRole("clinic_auth")
    const session = await readSession(tx, config, headers)
    if (session === null) throw new AppError("UNAUTHENTICATED")
    const allowed = await countCredentialAttempt(tx, {
      secret: config.secret,
      domain: "password-change",
      subject: session.userId,
      limit: PASSWORD_CHANGE_LIMIT,
      nowMs: deps.clock().getTime(),
    })
    if (!allowed) throw new AppError("RATE_LIMITED")
    return session.userId
  })

  await database.transaction(async (tx) => {
    await tx.setRole("clinic_auth")
    const account = await lockCredentialAccount(tx.orm, userId)
    if (account === undefined || account.password === null) {
      throw new AppError("UNAUTHENTICATED")
    }
    const valid = await verifyPassword({
      hash: account.password,
      password: input.currentPassword,
    })
    if (!valid) {
      throw new AppError("VALIDATION_ERROR", [
        { path: "body.currentPassword", code: "invalid" },
      ])
    }
    const replacement = await hashPassword(input.newPassword)
    await setCredentialPassword(tx.orm, userId, replacement)
    await deleteSessionsForUser(tx.orm, userId)
    await clearPasswordChangeCount(tx, {
      secret: config.secret,
      subject: userId,
    })
  })
}

// Counts one reset-link use per client address, before the token is read.
// A refused use writes nothing and never says whether the token was valid.
export async function countResetAttempt(
  database: Database,
  config: AuthConfig,
  client: string,
  deps: StaffPasswordDeps,
): Promise<void> {
  const allowed = await database.transaction(async (tx) => {
    await tx.setRole("clinic_auth")
    return countCredentialAttempt(tx, {
      secret: config.secret,
      domain: "reset-address",
      subject: client,
      limit: RESET_ADDRESS_LIMIT,
      nowMs: deps.clock().getTime(),
    })
  })
  if (!allowed) throw new AppError("RATE_LIMITED")
}

// Owner issues a reset for one managed nonowner. Any other target gets the same 404.
// One transaction resolves the session and the actor's active owner membership first.
export async function issueStaffReset(
  database: Database,
  config: AuthConfig,
  headers: Headers,
  clinicId: Id,
  membershipId: Id,
  deps: StaffPasswordDeps,
): Promise<IssuedReset> {
  const now = deps.clock()
  const nowIso = now.toISOString()
  const expiresAt = new Date(now.getTime() + RESET_TTL_MS).toISOString()
  const token = randomBytes(32).toString("base64url")
  const resetId = deps.newId()
  const auditId = deps.newId()

  await database.transaction(async (tx) => {
    await tx.setRole("clinic_auth")
    const session = await readSession(tx, config, headers)
    if (session === null) throw new AppError("UNAUTHENTICATED")
    const actorId = session.userId

    await tx.setRole("clinic_app")
    await tx.setLocal("app.clinic_id", clinicId)
    const actor = await findActorMembership(tx.orm, clinicId, actorId)
    if (
      actor === undefined ||
      !isLiveMember(actor, "owner") ||
      !hasPermission(actor.role, "staff:manage")
    ) {
      throw new AppError("FORBIDDEN")
    }
    const target = await findMembershipById(tx.orm, clinicId, membershipId)
    if (
      target === undefined ||
      target.userId === actorId ||
      !isLiveMember(target, "nonowner")
    ) {
      throw new AppError("NOT_FOUND")
    }
    await lockMembershipsOrdered(tx.orm, clinicId, [actorId, target.userId])

    await tx.setRole("clinic_auth")
    const binding = await findUserBinding(tx.orm, target.userId)
    if (binding?.managedClinicId !== clinicId) throw new AppError("NOT_FOUND")
    await revokeLiveResets(tx.orm, clinicId, target.userId, nowIso)
    await insertReset(tx.orm, {
      id: resetId,
      clinicId,
      userId: target.userId,
      issuedBy: actorId,
      tokenDigest: digestOf(token),
      createdAt: nowIso,
      expiresAt,
    })

    await tx.setRole("clinic_app")
    await tx.setLocal("app.clinic_id", clinicId)
    await insertAudit(tx.orm, {
      id: auditId,
      clinicId,
      actorId,
      entityId: target.userId,
      action: "create",
      createdAt: nowIso,
    })
  })

  return { resetPath: `/staff/reset-password#token=${token}`, expiresAt }
}

// Consumes a reset. Every failure is the same generic gone error (410).
export async function consumeStaffReset(
  database: Database,
  input: { readonly token: string; readonly newPassword: string },
  deps: StaffPasswordDeps,
  hooks: ConsumeHooks = {},
): Promise<void> {
  if (!TOKEN_PATTERN.test(input.token)) throw new AppError("INVITE_UNAVAILABLE")
  const digest = digestOf(input.token)
  const nowIso = deps.clock().toISOString()

  // Cheap liveness check first, so junk or replayed tokens never reach hashing.
  const candidate = await database.transaction(async (tx) => {
    await tx.setRole("clinic_auth")
    return findLiveResetByDigest(tx.orm, digest, nowIso)
  })
  if (candidate === undefined) throw new AppError("INVITE_UNAVAILABLE")

  const hash = await hashPassword(input.newPassword)
  const auditId = deps.newId()

  await database.transaction(async (tx) => {
    // Membership locks in ascending UUID order, then the reset row, then the credential.
    await tx.setRole("clinic_app")
    await tx.setLocal("app.clinic_id", candidate.clinicId)
    const locked = await lockMembershipsOrdered(tx.orm, candidate.clinicId, [
      candidate.issuedBy,
      candidate.userId,
    ])

    await tx.setRole("clinic_auth")
    const reset = await lockLiveReset(tx.orm, candidate.id, nowIso)
    if (reset === undefined || reset.userId !== candidate.userId) {
      throw new AppError("INVITE_UNAVAILABLE")
    }
    const issuerOk = isLiveMember(
      locked.find((row) => row.userId === candidate.issuedBy),
      "owner",
    )
    const targetOk = isLiveMember(
      locked.find((row) => row.userId === candidate.userId),
      "nonowner",
    )
    const binding = await findUserBinding(tx.orm, candidate.userId)
    if (
      !issuerOk ||
      !targetOk ||
      binding?.managedClinicId !== candidate.clinicId
    ) {
      throw new AppError("INVITE_UNAVAILABLE")
    }
    const account = await lockCredentialAccount(tx.orm, candidate.userId)
    if (account === undefined) throw new AppError("INVITE_UNAVAILABLE")

    await setCredentialPassword(tx.orm, candidate.userId, hash)
    await deleteSessionsForUser(tx.orm, candidate.userId)
    if (!(await markResetConsumed(tx.orm, candidate.id, nowIso))) {
      throw new AppError("INVITE_UNAVAILABLE")
    }
    hooks.afterConsume?.()

    await tx.setRole("clinic_app")
    await tx.setLocal("app.clinic_id", candidate.clinicId)
    await insertAudit(tx.orm, {
      id: auditId,
      clinicId: candidate.clinicId,
      actorId: null,
      entityId: candidate.userId,
      action: "update",
      createdAt: nowIso,
    })
  })
}
