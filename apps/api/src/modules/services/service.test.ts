import { auditLog } from "@clinic-os/db/schema/audit"
import { clinics } from "@clinic-os/db/schema/locations"
import { serviceProviders, services } from "@clinic-os/db/schema/services"
import { memberships, providers, users } from "@clinic-os/db/schema/staff"
import { createTestDatabase, type TestDatabase } from "@clinic-os/db/test"
import { and, asc, eq } from "drizzle-orm"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { AppError } from "../../lib/http.ts"
import { withTenant } from "../../lib/tenancy.ts"
import {
  findService,
  listServices,
  lockService,
  patchService,
  syncProviders,
  writeService,
} from "./repo.ts"
import { createServicesService, mapServiceDbError } from "./service.ts"

const CLINIC_A = "018f0f0f-0000-7000-8000-00000000c001"
const CLINIC_B = "018f0f0f-0000-7000-8000-00000000d001"

const USER_A = "018f0f0f-0000-7000-8000-00000000c101"
const USER_B = "018f0f0f-0000-7000-8000-00000000d101"

const MEM_A = "018f0f0f-0000-7000-8000-00000000c201"
const MEM_B = "018f0f0f-0000-7000-8000-00000000d201"

const PROV_A = "018f0f0f-0000-7000-8000-00000000c301"

const T1 = new Date("2026-12-23T10:00:00.000Z")
const T2 = new Date("2026-12-23T10:05:00.000Z")
const T3 = new Date("2026-12-23T10:10:00.000Z")
const T4 = new Date("2026-12-23T10:15:00.000Z")

const email = (local: string) =>
  `${local}${String.fromCharCode(64)}example.test`

function makeIdGenerator(prefixHex: string): () => string {
  let counter = 1
  return () => {
    const suffix = counter.toString(16).padStart(4, "0")
    counter += 1
    return `018f0f0f-0000-7000-8000-${prefixHex}${suffix}`
  }
}

describe("services transactional CRUD and audit service", () => {
  let testDb: TestDatabase

  beforeAll(async () => {
    testDb = await createTestDatabase()

    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      await tx.orm.insert(users).values([
        { id: USER_A, name: "مالك أ", email: email("service-a") },
        { id: USER_B, name: "مالك ب", email: email("service-b") },
      ])
    })

    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_A)
      await tx.orm.insert(clinics).values({
        id: CLINIC_A,
        name: "عيادة الخدمة أ",
        slug: "service-demo-a",
      })
      await tx.orm.insert(memberships).values({
        id: MEM_A,
        clinicId: CLINIC_A,
        userId: USER_A,
        role: "owner",
        active: true,
      })
      await tx.orm.insert(providers).values({
        id: PROV_A,
        clinicId: CLINIC_A,
        userId: USER_A,
        displayName: "د. أ",
      })
    })

    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_B)
      await tx.orm.insert(clinics).values({
        id: CLINIC_B,
        name: "عيادة الخدمة ب",
        slug: "service-demo-b",
      })
      await tx.orm.insert(memberships).values({
        id: MEM_B,
        clinicId: CLINIC_B,
        userId: USER_B,
        role: "owner",
        active: true,
      })
    })
  })

  afterAll(async () => {
    await testDb?.close()
  })

  it("handles create, patch, no-op patch, delete, 404, and audit lifecycle with fixed clock", async () => {
    let currentTime = T1
    const svc = createServicesService({
      clock: () => currentTime,
      newId: makeIdGenerator("00001000"),
    })

    const created = await withTenant(
      testDb.database,
      CLINIC_A,
      USER_A,
      async (scope) =>
        svc.create(scope, {
          nameAr: "كشف عام",
          nameEn: "General consultation",
          kind: "consultation",
          durationMin: 30,
          pricePiastres: 125050,
          onlineVisible: true,
          providerIds: [PROV_A],
        }),
    )

    expect(created).toEqual({
      id: created.id,
      nameAr: "كشف عام",
      nameEn: "General consultation",
      kind: "consultation",
      durationMin: 30,
      pricePiastres: 125050,
      onlineVisible: true,
      providerIds: [PROV_A],
      createdAt: T1.toISOString(),
      updatedAt: T1.toISOString(),
    })

    await withTenant(testDb.database, CLINIC_A, USER_A, async (scope) => {
      const audits = await scope.orm
        .select()
        .from(auditLog)
        .where(
          and(
            eq(auditLog.clinicId, CLINIC_A),
            eq(auditLog.entityId, created.id),
          ),
        )
      expect(audits).toHaveLength(1)
      expect(audits[0]?.action).toBe("create")
      expect(audits[0]?.diffJson).toEqual({ before: null, after: created })
    })

    currentTime = T2
    const patched = await withTenant(
      testDb.database,
      CLINIC_A,
      USER_A,
      async (scope) => svc.patch(scope, created.id, { pricePiastres: 130000 }),
    )

    expect(patched).toEqual({
      ...created,
      pricePiastres: 130000,
      updatedAt: T2.toISOString(),
    })

    await withTenant(testDb.database, CLINIC_A, USER_A, async (scope) => {
      const audits = await scope.orm
        .select()
        .from(auditLog)
        .where(
          and(
            eq(auditLog.clinicId, CLINIC_A),
            eq(auditLog.entityId, created.id),
          ),
        )
        .orderBy(asc(auditLog.createdAt))
      expect(audits).toHaveLength(2)
      expect(audits[1]?.action).toBe("update")
      expect(audits[1]?.diffJson).toEqual({ before: created, after: patched })
    })

    currentTime = T3
    const noOp = await withTenant(
      testDb.database,
      CLINIC_A,
      USER_A,
      async (scope) => svc.patch(scope, created.id, { pricePiastres: 130000 }),
    )
    expect(noOp).toEqual(patched)
    expect(noOp.updatedAt).toBe(T2.toISOString())

    await withTenant(testDb.database, CLINIC_A, USER_A, async (scope) => {
      const audits = await scope.orm
        .select()
        .from(auditLog)
        .where(
          and(
            eq(auditLog.clinicId, CLINIC_A),
            eq(auditLog.entityId, created.id),
          ),
        )
      expect(audits).toHaveLength(2)
    })

    await expect(
      withTenant(testDb.database, CLINIC_B, USER_B, async (scope) =>
        svc.get(scope, created.id),
      ),
    ).rejects.toMatchObject({
      status: 404,
      code: "NOT_FOUND",
    } satisfies Partial<AppError>)

    currentTime = T4
    await withTenant(testDb.database, CLINIC_A, USER_A, async (scope) => {
      await svc.remove(scope, created.id)
    })

    await expect(
      withTenant(testDb.database, CLINIC_A, USER_A, async (scope) =>
        svc.get(scope, created.id),
      ),
    ).rejects.toMatchObject({
      status: 404,
      code: "NOT_FOUND",
    } satisfies Partial<AppError>)

    await expect(
      withTenant(testDb.database, CLINIC_A, USER_A, async (scope) =>
        svc.remove(scope, created.id),
      ),
    ).rejects.toMatchObject({
      status: 404,
      code: "NOT_FOUND",
    } satisfies Partial<AppError>)

    await withTenant(testDb.database, CLINIC_A, USER_A, async (scope) => {
      const listed = await svc.list(scope, { page: 1, pageSize: 20 })
      expect(listed.total).toBe(0)
      expect(listed.data).toEqual([])
    })

    await withTenant(testDb.database, CLINIC_A, USER_A, async (scope) => {
      const [stored] = await scope.orm
        .select({ deletedAt: services.deletedAt })
        .from(services)
        .where(
          and(eq(services.clinicId, CLINIC_A), eq(services.id, created.id)),
        )
      expect(stored?.deletedAt).not.toBeNull()

      const links = await scope.orm
        .select({ deletedAt: serviceProviders.deletedAt })
        .from(serviceProviders)
        .where(
          and(
            eq(serviceProviders.clinicId, CLINIC_A),
            eq(serviceProviders.serviceId, created.id),
          ),
        )
      expect(links).toHaveLength(1)
      expect(links[0]?.deletedAt).not.toBeNull()

      const audits = await scope.orm
        .select()
        .from(auditLog)
        .where(
          and(
            eq(auditLog.clinicId, CLINIC_A),
            eq(auditLog.entityId, created.id),
          ),
        )
        .orderBy(asc(auditLog.createdAt))
      expect(audits).toHaveLength(3)
      expect(audits[2]?.action).toBe("delete")
      expect(audits[2]?.diffJson).toEqual({ before: patched, after: null })
    })
  })

  it("maps duplicate Arabic name in clinic A to 409, allows same name in clinic B, and preserves unexpected errors", async () => {
    const svc = createServicesService({
      clock: () => T1,
      newId: makeIdGenerator("00002000"),
    })

    const payload = {
      nameAr: "كشف متكرر",
      nameEn: null,
      kind: "consultation" as const,
      durationMin: 20,
      pricePiastres: 20000,
      onlineVisible: false,
      providerIds: [],
    }

    await withTenant(testDb.database, CLINIC_A, USER_A, async (scope) => {
      await svc.create(scope, payload)
    })

    await expect(
      withTenant(testDb.database, CLINIC_A, USER_A, async (scope) =>
        svc.create(scope, payload),
      ),
    ).rejects.toMatchObject({
      status: 409,
      code: "CONFLICT",
      messageKey: "errors.conflict",
    } satisfies Partial<AppError>)

    const inClinicB = await withTenant(
      testDb.database,
      CLINIC_B,
      USER_B,
      async (scope) => svc.create(scope, payload),
    )
    expect(inClinicB.nameAr).toBe("كشف متكرر")

    const wrapped = new Error("query failed", {
      cause: { code: "23505", constraint: "services_name_uq" },
    })
    expect(mapServiceDbError(wrapped)).toBeInstanceOf(AppError)
    expect(mapServiceDbError(wrapped)).toMatchObject({
      status: 409,
      code: "CONFLICT",
    })

    const unexpected = new Error("connection lost", {
      cause: { code: "08006" },
    })
    expect(mapServiceDbError(unexpected)).toBe(unexpected)
  })

  it("rolls back service, links, and audit rows when audit write fails", async () => {
    const failingAuditId = "018f0f0f-0000-7000-8000-000030000001"
    let first = true
    const failingSvc = createServicesService({
      clock: () => T1,
      newId: () => {
        if (first) {
          first = false
          return failingAuditId
        }
        return "018f0f0f-0000-7000-8000-000030000002"
      },
      repo: {
        findService,
        lockService,
        listServices,
        writeService,
        patchService,
        syncProviders,
        addServiceAudit: async () => {
          throw new Error("injected audit failure")
        },
      },
    })

    await expect(
      withTenant(testDb.database, CLINIC_A, USER_A, async (scope) =>
        failingSvc.create(scope, {
          nameAr: "كشف متراجع",
          nameEn: null,
          kind: "procedure",
          durationMin: 15,
          pricePiastres: 50000,
          onlineVisible: false,
          providerIds: [PROV_A],
        }),
      ),
    ).rejects.toThrow("injected audit failure")

    await withTenant(testDb.database, CLINIC_A, USER_A, async (scope) => {
      const serviceRows = await scope.orm
        .select()
        .from(services)
        .where(
          and(eq(services.clinicId, CLINIC_A), eq(services.id, failingAuditId)),
        )
      const linkRows = await scope.orm
        .select()
        .from(serviceProviders)
        .where(
          and(
            eq(serviceProviders.clinicId, CLINIC_A),
            eq(serviceProviders.serviceId, failingAuditId),
          ),
        )
      const auditRows = await scope.orm
        .select()
        .from(auditLog)
        .where(
          and(
            eq(auditLog.clinicId, CLINIC_A),
            eq(auditLog.entityId, failingAuditId),
          ),
        )

      expect(serviceRows).toHaveLength(0)
      expect(linkRows).toHaveLength(0)
      expect(auditRows).toHaveLength(0)
    })
  })
})
