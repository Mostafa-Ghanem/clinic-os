import type {
  branchCreateSchema,
  branchPatchSchema,
  clinicPatchSchema,
  providerPatchSchema,
  roomCreateSchema,
  roomPatchSchema,
} from "@clinic-os/shared/administration"
import type { Id, Instant } from "@clinic-os/shared/base"
import type { z } from "zod"
import { AppError } from "../../lib/http.ts"

type ClinicPatch = z.infer<typeof clinicPatchSchema>
type BranchCreate = z.infer<typeof branchCreateSchema>
type BranchPatch = z.infer<typeof branchPatchSchema>
type RoomCreate = z.infer<typeof roomCreateSchema>
type RoomPatch = z.infer<typeof roomPatchSchema>
type ProviderPatch = z.infer<typeof providerPatchSchema>

import type { TenantContext } from "../../lib/tenancy.ts"
import {
  type BranchRow,
  findActiveBranch,
  findActiveProvider,
  findActiveRoom,
  insertBranch,
  insertRoom,
  listActiveBranches,
  listActiveProviders,
  listActiveRooms,
  lockClinic,
  type ProviderRow,
  type RoomRow,
  readClinic,
  updateBranch,
  updateClinicName,
  updateProvider,
  updateRoom,
  writeAudit,
} from "./repo.ts"

export interface SettingsServiceDeps {
  readonly clock: () => Date
  readonly newId: () => Id
}

export interface ClinicView {
  readonly id: Id
  readonly name: string
}

export interface BranchView {
  readonly id: Id
  readonly name: string
  readonly address: string | null
  readonly phone: string | null
}

export interface RoomView {
  readonly id: Id
  readonly branchId: Id
  readonly name: string
  readonly kind: RoomRow["kind"]
}

export interface ProviderView {
  readonly id: Id
  readonly displayName: string
  readonly specialtyCode: string | null
  readonly licenseNo: string | null
}

export interface SettingsView {
  readonly clinic: ClinicView
  readonly branches: readonly BranchView[]
  readonly rooms: readonly RoomView[]
}

export interface ProfileView {
  readonly clinic: ClinicView
  readonly branches: readonly BranchView[]
  readonly providers: readonly ProviderView[]
}

// Postgres unique violations that the owner can cause by reusing a label.
const CONFLICT_CONSTRAINTS = new Set([
  "branches_clinic_id_name_key",
  "rooms_clinic_id_branch_id_name_key",
])

export function mapSettingsDbError(error: unknown): unknown {
  const visited = new Set<unknown>()
  let current: unknown = error
  while (
    typeof current === "object" &&
    current !== null &&
    !visited.has(current)
  ) {
    visited.add(current)
    const code = "code" in current ? current.code : undefined
    const constraint =
      "constraint" in current
        ? current.constraint
        : "constraint_name" in current
          ? current.constraint_name
          : undefined
    if (code === "23505" && typeof constraint === "string") {
      if (CONFLICT_CONSTRAINTS.has(constraint)) {
        return new AppError("CONFLICT")
      }
    }
    current = "cause" in current ? current.cause : undefined
  }
  return error
}

async function withConflictMapping<Result>(
  work: () => Promise<Result>,
): Promise<Result> {
  try {
    return await work()
  } catch (error: unknown) {
    throw mapSettingsDbError(error)
  }
}

function branchView(row: BranchRow): BranchView {
  return {
    id: row.id,
    name: row.name,
    address: row.address,
    phone: row.phone,
  }
}

function roomView(row: RoomRow): RoomView {
  return {
    id: row.id,
    branchId: row.branchId,
    name: row.name,
    kind: row.kind,
  }
}

function providerView(row: ProviderRow): ProviderView {
  return {
    id: row.id,
    displayName: row.displayName,
    specialtyCode: row.specialtyCode,
    licenseNo: row.licenseNo,
  }
}

function sortedFields(names: readonly string[]): string[] {
  return [...names].sort()
}

export interface SettingsService {
  readProfile(scope: TenantContext): Promise<ProfileView>
  readSettings(scope: TenantContext): Promise<SettingsView>
  renameClinic(scope: TenantContext, patch: ClinicPatch): Promise<ClinicView>
  createBranch(scope: TenantContext, input: BranchCreate): Promise<BranchView>
  patchBranch(
    scope: TenantContext,
    id: Id,
    patch: BranchPatch,
  ): Promise<BranchView>
  createRoom(scope: TenantContext, input: RoomCreate): Promise<RoomView>
  patchRoom(scope: TenantContext, id: Id, patch: RoomPatch): Promise<RoomView>
  patchProvider(
    scope: TenantContext,
    id: Id,
    patch: ProviderPatch,
  ): Promise<ProviderView>
}

export function createSettingsService(
  deps: SettingsServiceDeps,
): SettingsService {
  const now = (): Instant => deps.clock().toISOString()

  return {
    async readProfile(scope) {
      const clinic = await readClinic(scope)
      if (clinic === undefined) throw new AppError("NOT_FOUND")
      const [branchRows, providerRows] = await Promise.all([
        listActiveBranches(scope),
        listActiveProviders(scope),
      ])
      return {
        clinic: { id: clinic.id, name: clinic.name },
        branches: branchRows.map(branchView),
        providers: providerRows.map(providerView),
      }
    },

    async readSettings(scope) {
      const clinic = await readClinic(scope)
      if (clinic === undefined) throw new AppError("NOT_FOUND")
      const [branchRows, roomRows] = await Promise.all([
        listActiveBranches(scope),
        listActiveRooms(scope),
      ])
      return {
        clinic: { id: clinic.id, name: clinic.name },
        branches: branchRows.map(branchView),
        rooms: roomRows.map(roomView),
      }
    },

    async renameClinic(scope, patch) {
      const current = await lockClinic(scope)
      if (current === undefined) throw new AppError("NOT_FOUND")
      if (current.name === patch.name) {
        return { id: current.id, name: current.name }
      }
      const at = now()
      const updated = await withConflictMapping(() =>
        updateClinicName(scope, patch.name, at),
      )
      if (updated === undefined) throw new AppError("NOT_FOUND")
      await writeAudit(scope, {
        id: deps.newId(),
        entity: "clinic",
        entityId: scope.clinicId,
        action: "update",
        fields: ["name"],
        createdAt: at,
      })
      return { id: updated.id, name: updated.name }
    },

    async createBranch(scope, input) {
      const at = now()
      const id = deps.newId()
      const created = await withConflictMapping(() =>
        insertBranch(scope, {
          id,
          name: input.name,
          address: input.address ?? null,
          phone: input.phone ?? null,
          now: at,
        }),
      )
      const fields = sortedFields([
        "name",
        ...(input.address === undefined ? [] : ["address"]),
        ...(input.phone === undefined ? [] : ["phone"]),
      ])
      await writeAudit(scope, {
        id: deps.newId(),
        entity: "branch",
        entityId: created.id,
        action: "create",
        fields,
        createdAt: at,
      })
      return branchView(created)
    },

    async patchBranch(scope, id, patch) {
      const current = await findActiveBranch(scope, id, true)
      if (current === undefined) throw new AppError("NOT_FOUND")
      const changes: {
        name?: string
        address?: string | null
        phone?: string | null
      } = {}
      const fields: string[] = []
      if (patch.name !== undefined && patch.name !== current.name) {
        changes.name = patch.name
        fields.push("name")
      }
      if (patch.address !== undefined && patch.address !== current.address) {
        changes.address = patch.address
        fields.push("address")
      }
      if (patch.phone !== undefined && patch.phone !== current.phone) {
        changes.phone = patch.phone
        fields.push("phone")
      }
      if (fields.length === 0) return branchView(current)

      const at = now()
      const updated = await withConflictMapping(() =>
        updateBranch(scope, id, { ...changes, updatedAt: at }),
      )
      if (updated === undefined) throw new AppError("NOT_FOUND")
      await writeAudit(scope, {
        id: deps.newId(),
        entity: "branch",
        entityId: id,
        action: "update",
        fields: sortedFields(fields),
        createdAt: at,
      })
      return branchView(updated)
    },

    async createRoom(scope, input) {
      const branch = await findActiveBranch(scope, input.branchId, false)
      if (branch === undefined) throw new AppError("NOT_FOUND")
      const at = now()
      const id = deps.newId()
      const created = await withConflictMapping(() =>
        insertRoom(scope, {
          id,
          branchId: input.branchId,
          name: input.name,
          kind: input.kind,
          now: at,
        }),
      )
      await writeAudit(scope, {
        id: deps.newId(),
        entity: "room",
        entityId: created.id,
        action: "create",
        fields: ["branchId", "kind", "name"],
        createdAt: at,
      })
      return roomView(created)
    },

    async patchRoom(scope, id, patch) {
      const current = await findActiveRoom(scope, id, true)
      if (current === undefined) throw new AppError("NOT_FOUND")
      const changes: { name?: string; kind?: RoomRow["kind"] } = {}
      const fields: string[] = []
      if (patch.name !== undefined && patch.name !== current.name) {
        changes.name = patch.name
        fields.push("name")
      }
      if (patch.kind !== undefined && patch.kind !== current.kind) {
        changes.kind = patch.kind
        fields.push("kind")
      }
      if (fields.length === 0) return roomView(current)

      const at = now()
      const updated = await withConflictMapping(() =>
        updateRoom(scope, id, { ...changes, updatedAt: at }),
      )
      if (updated === undefined) throw new AppError("NOT_FOUND")
      await writeAudit(scope, {
        id: deps.newId(),
        entity: "room",
        entityId: id,
        action: "update",
        fields: sortedFields(fields),
        createdAt: at,
      })
      return roomView(updated)
    },

    async patchProvider(scope, id, patch) {
      const current = await findActiveProvider(scope, id)
      if (current === undefined) throw new AppError("NOT_FOUND")
      const changes: {
        displayName?: string
        specialtyCode?: string | null
        licenseNo?: string | null
      } = {}
      const fields: string[] = []
      if (
        patch.displayName !== undefined &&
        patch.displayName !== current.displayName
      ) {
        changes.displayName = patch.displayName
        fields.push("displayName")
      }
      if (
        patch.specialtyCode !== undefined &&
        patch.specialtyCode !== current.specialtyCode
      ) {
        changes.specialtyCode = patch.specialtyCode
        fields.push("specialtyCode")
      }
      if (
        patch.licenseNo !== undefined &&
        patch.licenseNo !== current.licenseNo
      ) {
        changes.licenseNo = patch.licenseNo
        fields.push("licenseNo")
      }
      if (fields.length === 0) return providerView(current)

      const at = now()
      const updated = await updateProvider(scope, id, {
        ...changes,
        updatedAt: at,
      })
      if (updated === undefined) throw new AppError("NOT_FOUND")
      await writeAudit(scope, {
        id: deps.newId(),
        entity: "provider",
        entityId: id,
        action: "update",
        fields: sortedFields(fields),
        createdAt: at,
      })
      return providerView(updated)
    },
  }
}
