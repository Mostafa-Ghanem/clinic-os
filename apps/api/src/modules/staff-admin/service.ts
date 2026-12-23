import type { StaffPatch } from "@clinic-os/shared/administration"
import type { Id, Instant } from "@clinic-os/shared/base"
import { AppError } from "../../lib/http.ts"
import type { TenantContext } from "../../lib/tenancy.ts"
import {
  countStaff,
  type DirectoryRow,
  findProviderForUser,
  insertProvider,
  listDirectory,
  listStaff,
  lockMembership,
  type MembershipRow,
  renameProvider,
  updateMembership,
  writeAudit,
} from "./repo.ts"

export { type MembershipRow, readUserNames } from "./repo.ts"

export interface StaffAdminServiceDeps {
  readonly clock: () => Date
  readonly newId: () => Id
}

export interface StaffPage {
  readonly rows: readonly MembershipRow[]
  readonly total: number
}

export interface StaffAdminService {
  listStaff(
    scope: TenantContext,
    page: { readonly limit: number; readonly offset: number },
  ): Promise<StaffPage>
  listDirectory(scope: TenantContext): Promise<readonly DirectoryRow[]>
  patchStaff(
    scope: TenantContext,
    membershipId: Id,
    patch: StaffPatch,
  ): Promise<MembershipRow>
}

// Creates or revives the doctor's provider profile for this clinic. Returns
// the profile id and whether a write happened, so no-op patches stay silent.
async function syncDoctorProfile(
  scope: TenantContext,
  deps: StaffAdminServiceDeps,
  userId: Id,
  displayName: string,
  at: Instant,
): Promise<{
  readonly providerId: Id
  readonly changed: boolean
  readonly created: boolean
}> {
  const existing = await findProviderForUser(scope, userId)
  if (existing === undefined) {
    const providerId = deps.newId()
    await insertProvider(scope, {
      id: providerId,
      userId,
      displayName,
      now: at,
    })
    return { providerId, changed: true, created: true }
  }
  if (!existing.deleted && existing.displayName === displayName) {
    return { providerId: existing.id, changed: false, created: false }
  }
  await renameProvider(scope, existing.id, displayName, at)
  return { providerId: existing.id, changed: true, created: false }
}

export function createStaffAdminService(
  deps: StaffAdminServiceDeps,
): StaffAdminService {
  const now = (): Instant => deps.clock().toISOString()

  return {
    async listStaff(scope, page) {
      const [rows, total] = await Promise.all([
        listStaff(scope, page),
        countStaff(scope),
      ])
      return { rows, total }
    },

    async listDirectory(scope) {
      return listDirectory(scope)
    },

    async patchStaff(scope, membershipId, patch) {
      const current = await lockMembership(scope, membershipId)
      if (current === undefined) throw new AppError("NOT_FOUND")
      // The owner is never changed here, so one active owner always remains.
      if (current.role === "owner") throw new AppError("CONFLICT")
      const at = now()

      if (patch.action !== "role") {
        const active = patch.action === "reactivate"
        if (current.active === active) return current
        await updateMembership(scope, membershipId, { active, updatedAt: at })
        await writeAudit(scope, {
          id: deps.newId(),
          entity: "membership",
          entityId: membershipId,
          action: "status_change",
          diffJson: { fields: ["active"], active },
          createdAt: at,
        })
        return { ...current, active }
      }

      const roleChanged = patch.role !== current.role
      const profile =
        patch.role === "doctor" && patch.providerName !== undefined
          ? await syncDoctorProfile(
              scope,
              deps,
              current.userId,
              patch.providerName,
              at,
            )
          : undefined
      const profileChanged = profile?.changed === true
      if (!roleChanged && !profileChanged) return current

      if (roleChanged) {
        await updateMembership(scope, membershipId, {
          role: patch.role,
          updatedAt: at,
        })
        await writeAudit(scope, {
          id: deps.newId(),
          entity: "membership",
          entityId: membershipId,
          action: "update",
          diffJson: { fields: ["role"], role: patch.role },
          createdAt: at,
        })
      }
      // The profile write is audited in the same transaction, whether or not
      // the role changed: field names only, never the display name.
      if (profile?.changed === true) {
        await writeAudit(scope, {
          id: deps.newId(),
          entity: "provider",
          entityId: profile.providerId,
          action: profile.created ? "create" : "update",
          diffJson: { fields: ["displayName"] },
          createdAt: at,
        })
      }
      return { ...current, role: patch.role }
    },
  }
}
