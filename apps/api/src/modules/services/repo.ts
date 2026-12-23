import { type AuditAction, auditLog } from "@clinic-os/db/schema/audit"
import { serviceProviders, services } from "@clinic-os/db/schema/services"
import { memberships, providers } from "@clinic-os/db/schema/staff"
import type { Id, Instant } from "@clinic-os/shared/base"
import {
  type Service,
  type ServiceKind,
  type ServiceList,
  serviceKindSchema,
} from "@clinic-os/shared/services"
import { and, asc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm"
import { z } from "zod"
import { AppError } from "../../lib/http.ts"
import type { TenantContext } from "../../lib/tenancy.ts"

const SERVICE_COLUMNS = {
  id: services.id,
  nameAr: services.nameAr,
  nameEn: services.nameEn,
  kind: services.kind,
  durationMin: services.durationMin,
  pricePiastres: services.pricePiastres,
  onlineVisible: services.onlineVisible,
  createdAt: services.createdAt,
  updatedAt: services.updatedAt,
}

interface ServiceRow {
  readonly id: string
  readonly nameAr: string
  readonly nameEn: string | null
  readonly kind: ServiceKind
  readonly durationMin: number
  readonly pricePiastres: number
  readonly onlineVisible: boolean
  readonly createdAt: string
  readonly updatedAt: string
}

export interface ListServicesPagination {
  readonly page: number
  readonly pageSize: number
}

export interface WriteServiceData {
  readonly id: Id
  readonly nameAr: string
  readonly nameEn: string | null
  readonly kind: ServiceKind
  readonly durationMin: number
  readonly pricePiastres: number
  readonly onlineVisible: boolean
  readonly createdAt?: Instant | undefined
  readonly updatedAt?: Instant | undefined
}

export interface PatchServicePayload {
  readonly nameAr?: string | undefined
  readonly nameEn?: string | null | undefined
  readonly kind?: ServiceKind | undefined
  readonly durationMin?: number | undefined
  readonly pricePiastres?: number | undefined
  readonly onlineVisible?: boolean | undefined
  readonly updatedAt?: Instant | undefined
  readonly deletedAt?: Instant | null | undefined
}

export interface ServiceAuditEvent {
  readonly id: Id
  readonly entityId: Id
  readonly action: AuditAction
  readonly diffJson: Record<string, unknown>
  readonly createdAt?: Instant | undefined
  readonly ip?: string | null | undefined
}

const listRowSchema = z.object({
  total: z.coerce.number().int().min(0),
  id: z.string().nullable(),
  name_ar: z.string().nullable(),
  name_en: z.string().nullable(),
  kind: serviceKindSchema.nullable(),
  duration_min: z.number().int().nullable(),
  price_piastres: z.number().int().nullable(),
  online_visible: z.boolean().nullable(),
  created_at: z.string().nullable(),
  updated_at: z.string().nullable(),
  provider_ids: z.array(z.string()).nullable(),
})

function toUtcMillis(value: string): Instant {
  const normalized = value.replace(" ", "T").replace(/([+-][0-9]{2})$/, "$1:00")
  const parsed = new Date(normalized)
  if (Number.isNaN(parsed.getTime())) {
    throw new Error("Invalid database timestamp")
  }
  return parsed.toISOString()
}

function toServiceDto(row: ServiceRow, providerIds: readonly Id[]): Service {
  return {
    id: row.id,
    nameAr: row.nameAr,
    nameEn: row.nameEn,
    kind: row.kind,
    durationMin: row.durationMin,
    pricePiastres: row.pricePiastres,
    onlineVisible: row.onlineVisible,
    providerIds: [...providerIds],
    createdAt: toUtcMillis(row.createdAt),
    updatedAt: toUtcMillis(row.updatedAt),
  }
}

async function listActiveProviderIds(
  scope: TenantContext,
  serviceId: Id,
): Promise<Id[]> {
  const rows = await scope.orm
    .select({ providerId: serviceProviders.providerId })
    .from(serviceProviders)
    .where(
      and(
        eq(serviceProviders.clinicId, scope.clinicId),
        eq(serviceProviders.serviceId, serviceId),
        isNull(serviceProviders.deletedAt),
      ),
    )
    .orderBy(asc(serviceProviders.providerId))

  return rows.map((row) => row.providerId)
}

async function loadService(
  scope: TenantContext,
  id: Id,
  lockForUpdate: boolean,
): Promise<Service | undefined> {
  const query = scope.orm
    .select(SERVICE_COLUMNS)
    .from(services)
    .where(
      and(
        eq(services.clinicId, scope.clinicId),
        eq(services.id, id),
        isNull(services.deletedAt),
      ),
    )
    .limit(1)

  const [row] = lockForUpdate ? await query.for("update") : await query
  if (row === undefined) {
    return undefined
  }

  const providerIds = await listActiveProviderIds(scope, row.id)
  return toServiceDto(row, providerIds)
}

export async function findService(
  scope: TenantContext,
  id: Id,
): Promise<Service | undefined> {
  return loadService(scope, id, false)
}

export async function lockService(
  scope: TenantContext,
  id: Id,
): Promise<Service | undefined> {
  return loadService(scope, id, true)
}

export async function listServices(
  scope: TenantContext,
  pagination: ListServicesPagination,
): Promise<ServiceList> {
  const offset = (pagination.page - 1) * pagination.pageSize
  const rawRows = await scope.orm.execute(sql`
    WITH active_services AS (
      SELECT
        s.id,
        s.name_ar,
        s.name_en,
        s.kind,
        s.duration_min,
        s.price_piastres,
        s.online_visible,
        s.created_at,
        s.updated_at
      FROM public.services AS s
      WHERE s.clinic_id = ${scope.clinicId}
        AND s.deleted_at IS NULL
    ),
    total_count AS (
      SELECT COUNT(*)::int AS total
      FROM active_services
    ),
    paged_services AS (
      SELECT
        a.id,
        a.name_ar,
        a.name_en,
        a.kind,
        a.duration_min,
        a.price_piastres,
        a.online_visible,
        a.created_at,
        a.updated_at,
        COALESCE(
          (
            SELECT json_agg(sp.provider_id ORDER BY sp.provider_id ASC)
            FROM public.service_providers AS sp
            WHERE sp.clinic_id = ${scope.clinicId}
              AND sp.service_id = a.id
              AND sp.deleted_at IS NULL
          ),
          '[]'::json
        ) AS provider_ids
      FROM active_services AS a
      ORDER BY a.created_at DESC, a.id DESC
      LIMIT ${pagination.pageSize}
      OFFSET ${offset}
    )
    SELECT
      tc.total,
      ps.id,
      ps.name_ar,
      ps.name_en,
      ps.kind,
      ps.duration_min,
      ps.price_piastres,
      ps.online_visible,
      ps.created_at,
      ps.updated_at,
      ps.provider_ids
    FROM total_count AS tc
    LEFT JOIN paged_services AS ps ON TRUE
    ORDER BY ps.created_at DESC NULLS LAST, ps.id DESC NULLS LAST
  `)

  const rows = z.array(listRowSchema).parse(rawRows)
  const total = rows[0]?.total ?? 0
  const data: Service[] = []

  for (const row of rows) {
    if (
      row.id === null ||
      row.name_ar === null ||
      row.kind === null ||
      row.duration_min === null ||
      row.price_piastres === null ||
      row.online_visible === null ||
      row.created_at === null ||
      row.updated_at === null
    ) {
      continue
    }
    data.push({
      id: row.id,
      nameAr: row.name_ar,
      nameEn: row.name_en,
      kind: row.kind,
      durationMin: row.duration_min,
      pricePiastres: row.price_piastres,
      onlineVisible: row.online_visible,
      providerIds: row.provider_ids ?? [],
      createdAt: toUtcMillis(row.created_at),
      updatedAt: toUtcMillis(row.updated_at),
    })
  }

  return {
    data,
    page: pagination.page,
    pageSize: pagination.pageSize,
    total,
  }
}

export async function writeService(
  scope: TenantContext,
  data: WriteServiceData,
): Promise<Service> {
  const [row] = await scope.orm
    .insert(services)
    .values({
      id: data.id,
      clinicId: scope.clinicId,
      nameAr: data.nameAr,
      nameEn: data.nameEn,
      kind: data.kind,
      durationMin: data.durationMin,
      pricePiastres: data.pricePiastres,
      onlineVisible: data.onlineVisible,
      ...(data.createdAt !== undefined ? { createdAt: data.createdAt } : {}),
      ...(data.updatedAt !== undefined ? { updatedAt: data.updatedAt } : {}),
    })
    .returning(SERVICE_COLUMNS)

  if (row === undefined) {
    throw new Error("Failed to insert service")
  }

  return toServiceDto(row, [])
}

export async function patchService(
  scope: TenantContext,
  id: Id,
  payload: PatchServicePayload,
): Promise<Service | undefined> {
  const updates: Partial<typeof services.$inferInsert> = {}
  if (payload.nameAr !== undefined) updates.nameAr = payload.nameAr
  if (payload.nameEn !== undefined) updates.nameEn = payload.nameEn
  if (payload.kind !== undefined) updates.kind = payload.kind
  if (payload.durationMin !== undefined) {
    updates.durationMin = payload.durationMin
  }
  if (payload.pricePiastres !== undefined) {
    updates.pricePiastres = payload.pricePiastres
  }
  if (payload.onlineVisible !== undefined) {
    updates.onlineVisible = payload.onlineVisible
  }
  if (payload.updatedAt !== undefined) updates.updatedAt = payload.updatedAt
  if (payload.deletedAt !== undefined) updates.deletedAt = payload.deletedAt

  if (Object.keys(updates).length === 0) {
    return findService(scope, id)
  }

  const [row] = await scope.orm
    .update(services)
    .set(updates)
    .where(
      and(
        eq(services.clinicId, scope.clinicId),
        eq(services.id, id),
        isNull(services.deletedAt),
      ),
    )
    .returning(SERVICE_COLUMNS)

  if (row === undefined) {
    return undefined
  }

  const providerIds = await listActiveProviderIds(scope, row.id)
  return toServiceDto(row, providerIds)
}

export async function syncProviders(
  scope: TenantContext,
  serviceId: Id,
  providerIds: readonly Id[],
  now: Instant,
  newId: () => Id,
): Promise<Id[]> {
  const requested = [...new Set(providerIds)].sort()

  if (requested.length > 0) {
    const matched = await scope.orm
      .select({ id: providers.id })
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
          inArray(providers.id, requested),
          isNull(providers.deletedAt),
          eq(memberships.clinicId, scope.clinicId),
          eq(memberships.active, true),
          isNull(memberships.deletedAt),
        ),
      )
      .orderBy(asc(providers.id))
      .for("share")

    if (matched.length !== requested.length) {
      throw new AppError("VALIDATION_ERROR", [
        { path: "body.providerIds", code: "unknown_provider" },
      ])
    }
  }

  const existing = await scope.orm
    .select({
      id: serviceProviders.id,
      providerId: serviceProviders.providerId,
      deletedAt: serviceProviders.deletedAt,
    })
    .from(serviceProviders)
    .where(
      and(
        eq(serviceProviders.clinicId, scope.clinicId),
        eq(serviceProviders.serviceId, serviceId),
      ),
    )
    .orderBy(asc(serviceProviders.providerId))
    .for("update")

  const requestedSet = new Set(requested)
  const existingByProvider = new Map(
    existing.map((row) => [row.providerId, row]),
  )

  const toDeleteIds = existing
    .filter(
      (row) => row.deletedAt === null && !requestedSet.has(row.providerId),
    )
    .map((row) => row.id)
  const toReactivateIds = existing
    .filter((row) => row.deletedAt !== null && requestedSet.has(row.providerId))
    .map((row) => row.id)
  const toInsertProviderIds = requested.filter(
    (providerId) => !existingByProvider.has(providerId),
  )

  if (toDeleteIds.length > 0) {
    await scope.orm
      .update(serviceProviders)
      .set({ deletedAt: now, updatedAt: now })
      .where(
        and(
          eq(serviceProviders.clinicId, scope.clinicId),
          eq(serviceProviders.serviceId, serviceId),
          inArray(serviceProviders.id, toDeleteIds),
          isNull(serviceProviders.deletedAt),
        ),
      )
  }

  if (toReactivateIds.length > 0) {
    await scope.orm
      .update(serviceProviders)
      .set({ deletedAt: null, updatedAt: now })
      .where(
        and(
          eq(serviceProviders.clinicId, scope.clinicId),
          eq(serviceProviders.serviceId, serviceId),
          inArray(serviceProviders.id, toReactivateIds),
          isNotNull(serviceProviders.deletedAt),
        ),
      )
  }

  if (toInsertProviderIds.length > 0) {
    await scope.orm.insert(serviceProviders).values(
      toInsertProviderIds.map((providerId) => ({
        id: newId(),
        clinicId: scope.clinicId,
        serviceId,
        providerId,
        createdAt: now,
        updatedAt: now,
      })),
    )
  }

  return requested
}

export async function addServiceAudit(
  scope: TenantContext,
  event: ServiceAuditEvent,
): Promise<void> {
  await scope.orm.insert(auditLog).values({
    id: event.id,
    clinicId: scope.clinicId,
    actorId: scope.userId,
    entity: "service",
    entityId: event.entityId,
    action: event.action,
    diffJson: event.diffJson,
    ...(event.createdAt !== undefined ? { createdAt: event.createdAt } : {}),
    ...(event.ip !== undefined ? { ip: event.ip } : {}),
  })
}
