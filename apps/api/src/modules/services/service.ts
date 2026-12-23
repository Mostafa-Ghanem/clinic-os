import type { Id } from "@clinic-os/shared/base"
import type {
  Service,
  ServiceCreate,
  ServiceList,
  ServicePatch,
} from "@clinic-os/shared/services"
import { AppError } from "../../lib/http.ts"
import type { TenantContext } from "../../lib/tenancy.ts"
import {
  addServiceAudit,
  findService,
  type ListServicesPagination,
  listServices,
  lockService,
  type PatchServicePayload,
  patchService,
  syncProviders,
  writeService,
} from "./repo.ts"

export interface ServicesRepo {
  readonly findService: typeof findService
  readonly lockService: typeof lockService
  readonly listServices: typeof listServices
  readonly writeService: typeof writeService
  readonly patchService: typeof patchService
  readonly syncProviders: typeof syncProviders
  readonly addServiceAudit: typeof addServiceAudit
}

export interface ServicesServiceDeps {
  readonly clock: () => Date
  readonly newId: () => Id
  readonly repo?: ServicesRepo | undefined
}

export interface ServicesService {
  list(
    scope: TenantContext,
    pagination: ListServicesPagination,
  ): Promise<ServiceList>
  get(scope: TenantContext, id: Id): Promise<Service>
  create(scope: TenantContext, input: ServiceCreate): Promise<Service>
  patch(scope: TenantContext, id: Id, input: ServicePatch): Promise<Service>
  remove(scope: TenantContext, id: Id): Promise<void>
}

const DEFAULT_REPO: ServicesRepo = {
  findService,
  lockService,
  listServices,
  writeService,
  patchService,
  syncProviders,
  addServiceAudit,
}

function isServiceNameConflict(error: unknown): boolean {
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
    if (code === "23505" && constraint === "services_name_uq") {
      return true
    }
    current = "cause" in current ? current.cause : undefined
  }
  return false
}

export function mapServiceDbError(error: unknown): unknown {
  if (isServiceNameConflict(error)) {
    return new AppError("CONFLICT")
  }
  return error
}

function sameStringArray(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index])
}

function sameObservableService(a: Service, b: Service): boolean {
  return (
    a.nameAr === b.nameAr &&
    a.nameEn === b.nameEn &&
    a.kind === b.kind &&
    a.durationMin === b.durationMin &&
    a.pricePiastres === b.pricePiastres &&
    a.onlineVisible === b.onlineVisible &&
    sameStringArray(a.providerIds, b.providerIds)
  )
}

export function createServicesService(
  deps: ServicesServiceDeps,
): ServicesService {
  const repo = deps.repo ?? DEFAULT_REPO

  return {
    async list(scope, pagination) {
      return repo.listServices(scope, pagination)
    },

    async get(scope, id) {
      const found = await repo.findService(scope, id)
      if (found === undefined) {
        throw new AppError("NOT_FOUND")
      }
      return found
    },

    async create(scope, input) {
      const now = deps.clock().toISOString()
      const id = deps.newId()

      let created: Service
      try {
        created = await repo.writeService(scope, {
          id,
          nameAr: input.nameAr,
          nameEn: input.nameEn,
          kind: input.kind,
          durationMin: input.durationMin,
          pricePiastres: input.pricePiastres,
          onlineVisible: input.onlineVisible,
          createdAt: now,
          updatedAt: now,
        })
      } catch (error: unknown) {
        throw mapServiceDbError(error)
      }

      const providerIds =
        input.providerIds.length > 0
          ? await repo.syncProviders(
              scope,
              created.id,
              input.providerIds,
              now,
              deps.newId,
            )
          : []

      const after: Service = {
        ...created,
        providerIds,
      }

      await repo.addServiceAudit(scope, {
        id: deps.newId(),
        entityId: after.id,
        action: "create",
        diffJson: { before: null, after },
        createdAt: now,
      })

      return after
    },

    async patch(scope, id, input) {
      const before = await repo.lockService(scope, id)
      if (before === undefined) {
        throw new AppError("NOT_FOUND")
      }

      const nextProviderIds =
        input.providerIds !== undefined
          ? [...new Set(input.providerIds)].sort()
          : before.providerIds

      const candidate: Service = {
        ...before,
        ...(input.nameAr !== undefined ? { nameAr: input.nameAr } : {}),
        ...(input.nameEn !== undefined ? { nameEn: input.nameEn } : {}),
        ...(input.kind !== undefined ? { kind: input.kind } : {}),
        ...(input.durationMin !== undefined
          ? { durationMin: input.durationMin }
          : {}),
        ...(input.pricePiastres !== undefined
          ? { pricePiastres: input.pricePiastres }
          : {}),
        ...(input.onlineVisible !== undefined
          ? { onlineVisible: input.onlineVisible }
          : {}),
        providerIds: nextProviderIds,
      }

      if (sameObservableService(before, candidate)) {
        return before
      }

      const now = deps.clock().toISOString()

      const syncedProviderIds =
        input.providerIds !== undefined
          ? await repo.syncProviders(
              scope,
              id,
              input.providerIds,
              now,
              deps.newId,
            )
          : undefined

      const patchPayload: PatchServicePayload = {
        ...(input.nameAr !== undefined ? { nameAr: input.nameAr } : {}),
        ...(input.nameEn !== undefined ? { nameEn: input.nameEn } : {}),
        ...(input.kind !== undefined ? { kind: input.kind } : {}),
        ...(input.durationMin !== undefined
          ? { durationMin: input.durationMin }
          : {}),
        ...(input.pricePiastres !== undefined
          ? { pricePiastres: input.pricePiastres }
          : {}),
        ...(input.onlineVisible !== undefined
          ? { onlineVisible: input.onlineVisible }
          : {}),
        updatedAt: now,
      }

      let patched: Service | undefined
      try {
        patched = await repo.patchService(scope, id, patchPayload)
      } catch (error: unknown) {
        throw mapServiceDbError(error)
      }

      if (patched === undefined) {
        throw new AppError("NOT_FOUND")
      }

      const after: Service = {
        ...patched,
        providerIds: syncedProviderIds ?? patched.providerIds,
      }

      await repo.addServiceAudit(scope, {
        id: deps.newId(),
        entityId: id,
        action: "update",
        diffJson: { before, after },
        createdAt: now,
      })

      return after
    },

    async remove(scope, id) {
      const before = await repo.lockService(scope, id)
      if (before === undefined) {
        throw new AppError("NOT_FOUND")
      }

      const now = deps.clock().toISOString()
      await repo.syncProviders(scope, id, [], now, deps.newId)

      const deleted = await repo.patchService(scope, id, {
        deletedAt: now,
        updatedAt: now,
      })
      if (deleted === undefined) {
        throw new AppError("NOT_FOUND")
      }

      await repo.addServiceAudit(scope, {
        id: deps.newId(),
        entityId: id,
        action: "delete",
        diffJson: { before, after: null },
        createdAt: now,
      })
    },
  }
}
