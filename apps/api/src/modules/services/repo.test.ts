import { auditLog } from "@clinic-os/db/schema/audit"
import { clinics } from "@clinic-os/db/schema/locations"
import { serviceProviders } from "@clinic-os/db/schema/services"
import { memberships, providers, users } from "@clinic-os/db/schema/staff"
import { createTestDatabase, type TestDatabase } from "@clinic-os/db/test"
import { instantSchema } from "@clinic-os/shared/base"
import { serviceListSchema, serviceSchema } from "@clinic-os/shared/services"
import { and, asc, eq } from "drizzle-orm"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import type { AppError } from "../../lib/http.ts"
import { withTenant } from "../../lib/tenancy.ts"
import {
  addServiceAudit,
  findService,
  listServices,
  lockService,
  patchService,
  syncProviders,
  writeService,
} from "./repo.ts"

const CLINIC_A = "018f0f0f-0000-7000-8000-00000000a001"
const CLINIC_B = "018f0f0f-0000-7000-8000-00000000b001"

const USER_A1 = "018f0f0f-0000-7000-8000-00000000a101"
const USER_A2 = "018f0f0f-0000-7000-8000-00000000a102"
const USER_A3_INACTIVE = "018f0f0f-0000-7000-8000-00000000a103"
const USER_B1 = "018f0f0f-0000-7000-8000-00000000b101"

const MEM_A1 = "018f0f0f-0000-7000-8000-00000000a201"
const MEM_A2 = "018f0f0f-0000-7000-8000-00000000a202"
const MEM_A3 = "018f0f0f-0000-7000-8000-00000000a203"
const MEM_B1 = "018f0f0f-0000-7000-8000-00000000b201"

const PROV_A1 = "018f0f0f-0000-7000-8000-00000000a301"
const PROV_A2 = "018f0f0f-0000-7000-8000-00000000a302"
const PROV_A3_INACTIVE = "018f0f0f-0000-7000-8000-00000000a303"
const PROV_B1 = "018f0f0f-0000-7000-8000-00000000b301"

const SERVICE_A1 = "018f0f0f-0000-7000-8000-00000000a401"
const SERVICE_A2_TIE = "018f0f0f-0000-7000-8000-00000000a409"
const SERVICE_B1 = "018f0f0f-0000-7000-8000-00000000b401"

const LINK_1 = "018f0f0f-0000-7000-8000-00000000a501"
const LINK_2 = "018f0f0f-0000-7000-8000-00000000a502"
const LINK_UNUSED = "018f0f0f-0000-7000-8000-00000000a509"
const AUDIT_1 = "018f0f0f-0000-7000-8000-00000000a601"

const T1 = "2026-12-23T10:00:00.000Z"
const T2 = "2026-12-23T10:05:00.000Z"
const T3 = "2026-12-23T10:10:00.000Z"
const T4 = "2026-12-23T10:15:00.000Z"

const email = (local: string) =>
  `${local}${String.fromCharCode(64)}example.test`

describe("services tenant-scoped repository", () => {
  let testDb: TestDatabase

  beforeAll(async () => {
    testDb = await createTestDatabase()

    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      await tx.orm.insert(users).values([
        { id: USER_A1, name: "دكتور أ١", email: email("svc-a1") },
        { id: USER_A2, name: "دكتور أ٢", email: email("svc-a2") },
        { id: USER_A3_INACTIVE, name: "دكتور أ٣", email: email("svc-a3") },
        { id: USER_B1, name: "دكتور ب١", email: email("svc-b1") },
      ])
    })

    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_A)
      await tx.orm.insert(clinics).values({
        id: CLINIC_A,
        name: "عيادة الخدمات أ",
        slug: "svc-demo-a",
      })
      await tx.orm.insert(memberships).values([
        {
          id: MEM_A1,
          clinicId: CLINIC_A,
          userId: USER_A1,
          role: "owner",
          active: true,
        },
        {
          id: MEM_A2,
          clinicId: CLINIC_A,
          userId: USER_A2,
          role: "doctor",
          active: true,
        },
        {
          id: MEM_A3,
          clinicId: CLINIC_A,
          userId: USER_A3_INACTIVE,
          role: "doctor",
          active: false,
        },
      ])
      await tx.orm.insert(providers).values([
        {
          id: PROV_A1,
          clinicId: CLINIC_A,
          userId: USER_A1,
          displayName: "د. أ١",
        },
        {
          id: PROV_A2,
          clinicId: CLINIC_A,
          userId: USER_A2,
          displayName: "د. أ٢",
        },
        {
          id: PROV_A3_INACTIVE,
          clinicId: CLINIC_A,
          userId: USER_A3_INACTIVE,
          displayName: "د. أ٣",
        },
      ])
    })

    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_B)
      await tx.orm.insert(clinics).values({
        id: CLINIC_B,
        name: "عيادة الخدمات ب",
        slug: "svc-demo-b",
      })
      await tx.orm.insert(memberships).values({
        id: MEM_B1,
        clinicId: CLINIC_B,
        userId: USER_B1,
        role: "owner",
        active: true,
      })
      await tx.orm.insert(providers).values({
        id: PROV_B1,
        clinicId: CLINIC_B,
        userId: USER_B1,
        displayName: "د. ب١",
      })
    })

    await withTenant(testDb.database, CLINIC_A, USER_A1, async (scope) => {
      await writeService(scope, {
        id: SERVICE_A1,
        nameAr: "كشف باطنة",
        nameEn: "Internal medicine",
        kind: "consultation",
        durationMin: 30,
        pricePiastres: 35000,
        onlineVisible: true,
        createdAt: T1,
        updatedAt: T1,
      })
    })

    await withTenant(testDb.database, CLINIC_B, USER_B1, async (scope) => {
      await writeService(scope, {
        id: SERVICE_B1,
        nameAr: "كشف أطفال",
        nameEn: null,
        kind: "consultation",
        durationMin: 20,
        pricePiastres: 25000,
        onlineVisible: false,
        createdAt: T1,
        updatedAt: T1,
      })
    })
  })

  afterAll(async () => {
    await testDb?.close()
  })

  it("isolates find, lock, and list across clinics and keeps snapshot total on empty pages", async () => {
    await withTenant(testDb.database, CLINIC_A, USER_A1, async (scope) => {
      expect(await findService(scope, SERVICE_B1)).toBeUndefined()
      expect(await lockService(scope, SERVICE_B1)).toBeUndefined()

      const found = await findService(scope, SERVICE_A1)
      expect(found).toBeDefined()
      expect(serviceSchema.parse(found)).toMatchObject({
        id: SERVICE_A1,
        providerIds: [],
        createdAt: T1,
        updatedAt: T1,
      })
      expect(instantSchema.safeParse(found?.createdAt).success).toBe(true)

      const locked = await lockService(scope, SERVICE_A1)
      expect(locked).toEqual(found)

      const page1 = await listServices(scope, { page: 1, pageSize: 20 })
      expect(serviceListSchema.parse(page1)).toMatchObject({
        total: 1,
        page: 1,
        pageSize: 20,
      })
      expect(page1.data.map((item) => item.id)).toEqual([SERVICE_A1])
      expect(page1.data[0]?.providerIds).toEqual([])

      const page2 = await listServices(scope, { page: 2, pageSize: 20 })
      expect(serviceListSchema.parse(page2)).toEqual({
        data: [],
        page: 2,
        pageSize: 20,
        total: 1,
      })
    })
  })

  it("rejects cross-tenant and inactive-membership provider links with 400 and stores no link", async () => {
    await expect(
      withTenant(testDb.database, CLINIC_A, USER_A1, async (scope) =>
        syncProviders(scope, SERVICE_A1, [PROV_B1], T2, () => LINK_UNUSED),
      ),
    ).rejects.toMatchObject({
      status: 400,
      code: "VALIDATION_ERROR",
      details: [{ path: "body.providerIds", code: "unknown_provider" }],
    } satisfies Partial<AppError>)

    await expect(
      withTenant(testDb.database, CLINIC_A, USER_A1, async (scope) =>
        syncProviders(
          scope,
          SERVICE_A1,
          [PROV_A1, PROV_A3_INACTIVE],
          T2,
          () => LINK_UNUSED,
        ),
      ),
    ).rejects.toMatchObject({
      status: 400,
      code: "VALIDATION_ERROR",
      details: [{ path: "body.providerIds", code: "unknown_provider" }],
    } satisfies Partial<AppError>)

    await withTenant(testDb.database, CLINIC_A, USER_A1, async (scope) => {
      const links = await scope.orm
        .select()
        .from(serviceProviders)
        .where(
          and(
            eq(serviceProviders.clinicId, CLINIC_A),
            eq(serviceProviders.serviceId, SERVICE_A1),
          ),
        )
      expect(links).toHaveLength(0)
    })
  })

  it("preserves link IDs across link -> clear -> re-add and returns sorted providerIds", async () => {
    const ids = [LINK_1, LINK_2]
    let nextIdx = 0
    const nextId = () => {
      const id = ids[nextIdx]
      nextIdx += 1
      if (id === undefined) {
        throw new Error("Unexpected extra link ID allocation")
      }
      return id
    }

    await withTenant(testDb.database, CLINIC_A, USER_A1, async (scope) => {
      const linked = await syncProviders(
        scope,
        SERVICE_A1,
        [PROV_A2, PROV_A1],
        T2,
        nextId,
      )
      expect(linked).toEqual([PROV_A1, PROV_A2])

      const initialRows = await scope.orm
        .select({
          id: serviceProviders.id,
          providerId: serviceProviders.providerId,
          deletedAt: serviceProviders.deletedAt,
        })
        .from(serviceProviders)
        .where(
          and(
            eq(serviceProviders.clinicId, CLINIC_A),
            eq(serviceProviders.serviceId, SERVICE_A1),
          ),
        )
        .orderBy(asc(serviceProviders.providerId))

      expect(initialRows).toEqual([
        { id: LINK_1, providerId: PROV_A1, deletedAt: null },
        { id: LINK_2, providerId: PROV_A2, deletedAt: null },
      ])

      const cleared = await syncProviders(scope, SERVICE_A1, [], T3, nextId)
      expect(cleared).toEqual([])
      expect((await findService(scope, SERVICE_A1))?.providerIds).toEqual([])

      const reAdded = await syncProviders(
        scope,
        SERVICE_A1,
        [PROV_A2, PROV_A1],
        T4,
        nextId,
      )
      expect(reAdded).toEqual([PROV_A1, PROV_A2])

      const finalRows = await scope.orm
        .select({
          id: serviceProviders.id,
          providerId: serviceProviders.providerId,
          deletedAt: serviceProviders.deletedAt,
        })
        .from(serviceProviders)
        .where(
          and(
            eq(serviceProviders.clinicId, CLINIC_A),
            eq(serviceProviders.serviceId, SERVICE_A1),
          ),
        )
        .orderBy(asc(serviceProviders.providerId))

      expect(finalRows).toEqual([
        { id: LINK_1, providerId: PROV_A1, deletedAt: null },
        { id: LINK_2, providerId: PROV_A2, deletedAt: null },
      ])
      expect((await findService(scope, SERVICE_A1))?.providerIds).toEqual([
        PROV_A1,
        PROV_A2,
      ])
      expect(
        (await listServices(scope, { page: 1, pageSize: 20 })).data[0]
          ?.providerIds,
      ).toEqual([PROV_A1, PROV_A2])
    })
  })

  it("sorts equal created_at by higher UUID first, patches, soft-deletes, and writes audit rows", async () => {
    await withTenant(testDb.database, CLINIC_A, USER_A1, async (scope) => {
      await writeService(scope, {
        id: SERVICE_A2_TIE,
        nameAr: "متابعة باطنة",
        nameEn: "Follow-up",
        kind: "follow_up",
        durationMin: 15,
        pricePiastres: 15000,
        onlineVisible: false,
        createdAt: T1,
        updatedAt: T1,
      })

      const listed = await listServices(scope, { page: 1, pageSize: 20 })
      expect(listed.total).toBe(2)
      expect(listed.data.map((item) => item.id)).toEqual([
        SERVICE_A2_TIE,
        SERVICE_A1,
      ])

      const patched = await patchService(scope, SERVICE_A2_TIE, {
        pricePiastres: 17500,
        updatedAt: T2,
      })
      expect(patched).toMatchObject({
        id: SERVICE_A2_TIE,
        pricePiastres: 17500,
        updatedAt: T2,
      })
      expect(
        await patchService(scope, SERVICE_B1, { pricePiastres: 100 }),
      ).toBeUndefined()

      await addServiceAudit(scope, {
        id: AUDIT_1,
        entityId: SERVICE_A2_TIE,
        action: "update",
        diffJson: {
          before: { pricePiastres: 15000 },
          after: { pricePiastres: 17500 },
        },
        createdAt: T2,
      })

      const [auditRow] = await scope.orm
        .select()
        .from(auditLog)
        .where(and(eq(auditLog.clinicId, CLINIC_A), eq(auditLog.id, AUDIT_1)))
      expect(auditRow).toMatchObject({
        id: AUDIT_1,
        clinicId: CLINIC_A,
        actorId: USER_A1,
        entity: "service",
        entityId: SERVICE_A2_TIE,
        action: "update",
        diffJson: {
          before: { pricePiastres: 15000 },
          after: { pricePiastres: 17500 },
        },
      })

      await patchService(scope, SERVICE_A2_TIE, {
        deletedAt: T3,
        updatedAt: T3,
      })
      expect(await findService(scope, SERVICE_A2_TIE)).toBeUndefined()
      expect((await listServices(scope, { page: 1, pageSize: 20 })).total).toBe(
        1,
      )
    })
  })
})
