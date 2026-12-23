import { and, eq } from "drizzle-orm"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { clinics } from "../src/schema/locations.ts"
import { serviceProviders, services } from "../src/schema/services.ts"
import { memberships, providers, users } from "../src/schema/staff.ts"
import {
  createTestDatabase,
  getSqlState,
  type TestDatabase,
} from "./database.ts"

const CLINIC_A = "018f0f0f-0000-7000-8000-000000000001"
const CLINIC_B = "018f0f0f-0000-7000-8000-000000000002"

const USER_A = "018f0f0f-0000-7000-8000-000000003001"
const USER_B = "018f0f0f-0000-7000-8000-000000003002"

const MEMBERSHIP_A = "018f0f0f-0000-7000-8000-000000003101"
const MEMBERSHIP_B = "018f0f0f-0000-7000-8000-000000003102"

const PROVIDER_A = "018f0f0f-0000-7000-8000-000000003201"
const PROVIDER_B = "018f0f0f-0000-7000-8000-000000003202"

const SERVICE_A = "018f0f0f-0000-7000-8000-000000003301"
const SERVICE_B = "018f0f0f-0000-7000-8000-000000003302"
const SERVICE_B2 = "018f0f0f-0000-7000-8000-000000003303"
const SERVICE_BAD_DURATION = "018f0f0f-0000-7000-8000-000000003304"
const SERVICE_NEG_PRICE = "018f0f0f-0000-7000-8000-000000003305"
const SERVICE_DUP_NAME = "018f0f0f-0000-7000-8000-000000003306"
const SERVICE_SOFT_1 = "018f0f0f-0000-7000-8000-000000003307"
const SERVICE_SOFT_2 = "018f0f0f-0000-7000-8000-000000003308"

const LINK_A = "018f0f0f-0000-7000-8000-000000003401"
const LINK_B = "018f0f0f-0000-7000-8000-000000003402"
const LINK_B2 = "018f0f0f-0000-7000-8000-000000003403"
const LINK_CROSS_PROVIDER = "018f0f0f-0000-7000-8000-000000003404"
const LINK_CROSS_SERVICE = "018f0f0f-0000-7000-8000-000000003405"
const LINK_SOFT = "018f0f0f-0000-7000-8000-000000003406"
const LINK_SOFT_DUP = "018f0f0f-0000-7000-8000-000000003407"

const DOCTOR_A_EMAIL = `doctor-a${String.fromCharCode(64)}example.test`
const DOCTOR_B_EMAIL = `doctor-b${String.fromCharCode(64)}example.test`

const SOFT_DELETE_AT = "2026-12-23T11:00:00.000Z"

describe("services and service_providers schema, constraints, and tenant isolation", () => {
  let testDb: TestDatabase

  beforeAll(async () => {
    testDb = await createTestDatabase()

    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      await tx.orm.insert(users).values([
        {
          id: USER_A,
          name: "طبيب تجريبي أ",
          email: DOCTOR_A_EMAIL,
        },
        {
          id: USER_B,
          name: "طبيب تجريبي ب",
          email: DOCTOR_B_EMAIL,
        },
      ])
    })

    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_A)

      await tx.orm.insert(clinics).values({
        id: CLINIC_A,
        name: "عيادة تجريبية أ",
        slug: "demo-a",
      })
      await tx.orm.insert(memberships).values({
        id: MEMBERSHIP_A,
        clinicId: CLINIC_A,
        userId: USER_A,
        role: "doctor",
      })
      await tx.orm.insert(providers).values({
        id: PROVIDER_A,
        clinicId: CLINIC_A,
        userId: USER_A,
        displayName: "د. أ",
      })
      await tx.orm.insert(services).values({
        id: SERVICE_A,
        clinicId: CLINIC_A,
        nameAr: "كشف عام",
        nameEn: "General Consultation",
        kind: "consultation",
        durationMin: 30,
        pricePiastres: 125050,
      })
      await tx.orm.insert(serviceProviders).values({
        id: LINK_A,
        clinicId: CLINIC_A,
        serviceId: SERVICE_A,
        providerId: PROVIDER_A,
      })
    })

    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_B)

      await tx.orm.insert(clinics).values({
        id: CLINIC_B,
        name: "عيادة تجريبية ب",
        slug: "demo-b",
      })
      await tx.orm.insert(memberships).values({
        id: MEMBERSHIP_B,
        clinicId: CLINIC_B,
        userId: USER_B,
        role: "doctor",
      })
      await tx.orm.insert(providers).values({
        id: PROVIDER_B,
        clinicId: CLINIC_B,
        userId: USER_B,
        displayName: "د. ب",
      })
      await tx.orm.insert(services).values({
        id: SERVICE_B,
        clinicId: CLINIC_B,
        nameAr: "كشف عام",
        nameEn: "General Consultation",
        kind: "consultation",
        durationMin: 30,
        pricePiastres: 125050,
      })
      await tx.orm.insert(serviceProviders).values({
        id: LINK_B,
        clinicId: CLINIC_B,
        serviceId: SERVICE_B,
        providerId: PROVIDER_B,
      })
    })
  })

  afterAll(async () => {
    await testDb?.close()
  })

  it("verifies clinic_app is non-owner without bypass and RLS + S/I/U grants are active on both tables", async () => {
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")

      for (const tableName of ["services", "service_providers"] as const) {
        const qualified = `public.${tableName}`
        const meta = await tx.query<{
          current_user: string
          rolsuper: boolean
          rolbypassrls: boolean
          table_owner: string
          row_security_active: boolean
          can_select: boolean
          can_insert: boolean
          can_update: boolean
          can_delete: boolean
          can_truncate: boolean
        }>(
          `SELECT
             current_user AS current_user,
             r.rolsuper AS rolsuper,
             r.rolbypassrls AS rolbypassrls,
             c.relowner::regrole::text AS table_owner,
             row_security_active($1::regclass) AS row_security_active,
             has_table_privilege('clinic_app', $1::regclass, 'SELECT') AS can_select,
             has_table_privilege('clinic_app', $1::regclass, 'INSERT') AS can_insert,
             has_table_privilege('clinic_app', $1::regclass, 'UPDATE') AS can_update,
             has_table_privilege('clinic_app', $1::regclass, 'DELETE') AS can_delete,
             has_table_privilege('clinic_app', $1::regclass, 'TRUNCATE') AS can_truncate
           FROM pg_roles r
           CROSS JOIN pg_class c
           WHERE r.rolname = current_user
             AND c.oid = $1::regclass`,
          [qualified],
        )

        expect(meta.rows[0]).toMatchObject({
          current_user: "clinic_app",
          rolsuper: false,
          rolbypassrls: false,
          row_security_active: true,
          can_select: true,
          can_insert: true,
          can_update: true,
          can_delete: false,
          can_truncate: false,
        })
        expect(meta.rows[0]?.table_owner).not.toBe("clinic_app")
      }
    })
  })

  it("reads zero rows unscoped and only clinic A rows under clinic A for services and service_providers", async () => {
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      expect(await tx.orm.select().from(services)).toHaveLength(0)
      expect(await tx.orm.select().from(serviceProviders)).toHaveLength(0)
    })

    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_A)

      const aServices = await tx.orm.select().from(services)
      expect(aServices.map((row) => row.id)).toEqual([SERVICE_A])
      expect(aServices[0]?.durationMin).toBe(30)
      expect(aServices[0]?.pricePiastres).toBe(125050)
      expect(aServices[0]?.onlineVisible).toBe(false)

      const aLinks = await tx.orm.select().from(serviceProviders)
      expect(aLinks.map((row) => row.id)).toEqual([LINK_A])
    })
  })

  it("returns rowCount 0 when updating clinic B service or link under clinic A", async () => {
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_A)

      const updateServiceB = await tx.query(
        "UPDATE public.services SET price_piastres = 999 WHERE id = $1",
        [SERVICE_B],
      )
      expect(updateServiceB.rowCount).toBe(0)

      const updateLinkB = await tx.query(
        "UPDATE public.service_providers SET deleted_at = $1 WHERE id = $2",
        [SOFT_DELETE_AT, LINK_B],
      )
      expect(updateLinkB.rowCount).toBe(0)
    })
  })

  it("denies B-key INSERT under clinic A with 42501 on services and service_providers", async () => {
    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(services).values({
          id: SERVICE_B2,
          clinicId: CLINIC_B,
          nameAr: "متابعة",
          kind: "follow_up",
          durationMin: 15,
          pricePiastres: 50000,
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "42501")

    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(serviceProviders).values({
          id: LINK_B2,
          clinicId: CLINIC_B,
          serviceId: SERVICE_B,
          providerId: PROVIDER_B,
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "42501")
  })

  it("denies DELETE under clinic A with 42501 on services and service_providers", async () => {
    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm
          .delete(serviceProviders)
          .where(eq(serviceProviders.id, LINK_A))
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "42501")

    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.delete(services).where(eq(services.id, SERVICE_A))
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "42501")
  })

  it("rejects clinic A link referencing clinic B provider or clinic B service with 23503", async () => {
    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(serviceProviders).values({
          id: LINK_CROSS_PROVIDER,
          clinicId: CLINIC_A,
          serviceId: SERVICE_A,
          providerId: PROVIDER_B,
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23503")

    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(serviceProviders).values({
          id: LINK_CROSS_SERVICE,
          clinicId: CLINIC_A,
          serviceId: SERVICE_B,
          providerId: PROVIDER_A,
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23503")
  })

  it("rejects duration 7 and negative price with 23514", async () => {
    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(services).values({
          id: SERVICE_BAD_DURATION,
          clinicId: CLINIC_A,
          nameAr: "مدة غير صالحة",
          kind: "consultation",
          durationMin: 7,
          pricePiastres: 10000,
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23514")

    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(services).values({
          id: SERVICE_NEG_PRICE,
          clinicId: CLINIC_A,
          nameAr: "سعر سالب",
          kind: "consultation",
          durationMin: 15,
          pricePiastres: -1,
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23514")
  })

  it("rejects duplicate active Arabic service name in clinic A with 23505", async () => {
    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(services).values({
          id: SERVICE_DUP_NAME,
          clinicId: CLINIC_A,
          nameAr: "كشف عام",
          kind: "follow_up",
          durationMin: 15,
          pricePiastres: 50000,
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23505")
  })

  it("allows recreating an Arabic service name in clinic A after soft-delete", async () => {
    try {
      await testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)

        await tx.orm.insert(services).values({
          id: SERVICE_SOFT_1,
          clinicId: CLINIC_A,
          nameAr: "خدمة مؤقتة",
          kind: "procedure",
          durationMin: 20,
          pricePiastres: 75000,
        })

        await tx.orm
          .update(services)
          .set({ deletedAt: SOFT_DELETE_AT, updatedAt: SOFT_DELETE_AT })
          .where(eq(services.id, SERVICE_SOFT_1))

        const recreated = await tx.orm
          .insert(services)
          .values({
            id: SERVICE_SOFT_2,
            clinicId: CLINIC_A,
            nameAr: "خدمة مؤقتة",
            kind: "procedure",
            durationMin: 25,
            pricePiastres: 80000,
          })
          .returning()

        expect(recreated[0]?.id).toBe(SERVICE_SOFT_2)
      })
    } finally {
      await testDb.admin.query(
        "DELETE FROM public.services WHERE id = ANY($1::uuid[])",
        [[SERVICE_SOFT_1, SERVICE_SOFT_2]],
      )
    }
  })

  it("rejects duplicate (clinic_id, service_id, provider_id) even when soft-deleted and supports reactivation", async () => {
    try {
      await testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)

        await tx.orm.insert(services).values({
          id: SERVICE_SOFT_1,
          clinicId: CLINIC_A,
          nameAr: "خدمة ربط مؤقت",
          kind: "follow_up",
          durationMin: 15,
          pricePiastres: 40000,
        })

        await tx.orm.insert(serviceProviders).values({
          id: LINK_SOFT,
          clinicId: CLINIC_A,
          serviceId: SERVICE_SOFT_1,
          providerId: PROVIDER_A,
        })

        await tx.orm
          .update(serviceProviders)
          .set({ deletedAt: SOFT_DELETE_AT, updatedAt: SOFT_DELETE_AT })
          .where(eq(serviceProviders.id, LINK_SOFT))
      })

      await expect(
        testDb.database.transaction(async (tx) => {
          await tx.setRole("clinic_app")
          await tx.setLocal("app.clinic_id", CLINIC_A)
          await tx.orm.insert(serviceProviders).values({
            id: LINK_SOFT_DUP,
            clinicId: CLINIC_A,
            serviceId: SERVICE_SOFT_1,
            providerId: PROVIDER_A,
          })
        }),
      ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23505")

      await testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)

        const reactivated = await tx.orm
          .update(serviceProviders)
          .set({ deletedAt: null, updatedAt: SOFT_DELETE_AT })
          .where(
            and(
              eq(serviceProviders.clinicId, CLINIC_A),
              eq(serviceProviders.serviceId, SERVICE_SOFT_1),
              eq(serviceProviders.providerId, PROVIDER_A),
            ),
          )
          .returning()

        expect(reactivated[0]?.id).toBe(LINK_SOFT)
        expect(reactivated[0]?.deletedAt).toBeNull()
      })
    } finally {
      await testDb.admin.query(
        "DELETE FROM public.service_providers WHERE id = $1",
        [LINK_SOFT],
      )
      await testDb.admin.query("DELETE FROM public.services WHERE id = $1", [
        SERVICE_SOFT_1,
      ])
    }
  })

  it("exposes cross-tenant leak (expected 1 -> actual 2) in disposable negative control when RLS is disabled on services", async () => {
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_A)
      const activeCount = await tx.orm.select().from(services)
      expect(activeCount).toHaveLength(1)
    })

    await testDb.admin.query(
      "ALTER TABLE public.services DISABLE ROW LEVEL SECURITY",
    )
    try {
      await testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        const leaked = await tx.orm
          .select({ id: services.id })
          .from(services)
          .orderBy(services.id)
        expect(leaked).toHaveLength(2)
        expect(leaked.map((row) => row.id)).toEqual([SERVICE_A, SERVICE_B])
      })
    } finally {
      await testDb.admin.query(
        "ALTER TABLE public.services ENABLE ROW LEVEL SECURITY",
      )
    }
  })
})
