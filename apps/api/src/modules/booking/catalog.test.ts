import { branches, clinics } from "@clinic-os/db/schema/locations"
import { schedules } from "@clinic-os/db/schema/scheduling"
import { serviceProviders, services } from "@clinic-os/db/schema/services"
import { memberships, providers, users } from "@clinic-os/db/schema/staff"
import { createTestDatabase, type TestDatabase } from "@clinic-os/db/test"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import {
  getPublicCatalog,
  getPublicSlots,
  lockAndRequirePublicSlot,
} from "./catalog-service.ts"
import { withPublished } from "./scope.ts"

const id = (n: number) =>
  `018f0f0f-0000-7000-8000-${String(n).padStart(12, "0")}`
const date = "2026-02-03"
const now = "2026-02-01T00:00:00.000Z"

describe("public booking catalog", () => {
  let db: TestDatabase
  beforeAll(async () => {
    db = await createTestDatabase()
    await db.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      await tx.orm.insert(users).values({
        id: id(2),
        name: "Synthetic Owner",
        email: "catalog-owner@example.test",
      })
    })
    await db.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", id(1))
      await tx.orm.insert(clinics).values({
        id: id(1),
        name: "عيادة اختبار",
        slug: "catalog-test",
        published: true,
      })
      await tx.orm
        .insert(memberships)
        .values({ id: id(3), clinicId: id(1), userId: id(2), role: "owner" })
      await tx.orm
        .insert(branches)
        .values({ id: id(4), clinicId: id(1), name: "فرع عام" })
      await tx.orm.insert(providers).values({
        id: id(5),
        clinicId: id(1),
        userId: id(2),
        displayName: "طبيب اختبار",
      })
      await tx.orm.insert(services).values([
        {
          id: id(6),
          clinicId: id(1),
          nameAr: "خدمة عامة",
          kind: "consultation",
          durationMin: 30,
          pricePiastres: 10000,
          onlineVisible: true,
        },
        {
          id: id(7),
          clinicId: id(1),
          nameAr: "خدمة مخفية",
          kind: "consultation",
          durationMin: 30,
          pricePiastres: 10000,
          onlineVisible: false,
        },
      ])
      await tx.orm.insert(serviceProviders).values({
        id: id(8),
        clinicId: id(1),
        serviceId: id(6),
        providerId: id(5),
      })
      await tx.orm.insert(schedules).values({
        id: id(9),
        clinicId: id(1),
        providerId: id(5),
        branchId: id(4),
        weekday: 2,
        startTime: "10:00",
        endTime: "11:00",
        slotMin: 30,
      })
    })
  })
  afterAll(async () => {
    await db?.close()
  })

  it("projects only public active fields and prunes hidden services", async () => {
    const catalog = await withPublished(
      db.database,
      "catalog-test",
      getPublicCatalog,
    )
    expect(catalog).toMatchObject({
      name: "عيادة اختبار",
      branches: [{ id: id(4), name: "فرع عام" }],
    })
    expect(catalog.services).toEqual([
      expect.objectContaining({ id: id(6), providerIds: [id(5)] }),
    ])
    expect(JSON.stringify(catalog)).not.toContain("catalog-owner@example.test")
    expect(JSON.stringify(catalog)).not.toContain(id(2))
  })

  it("offers Cairo slots and rejects hidden services and stale starts", async () => {
    const query = { date, branchId: id(4), providerId: id(5), serviceId: id(6) }
    const response = await withPublished(db.database, "catalog-test", (scope) =>
      getPublicSlots(scope, query, now),
    )
    expect(response.available).toHaveLength(2)
    await expect(
      withPublished(db.database, "catalog-test", (scope) =>
        lockAndRequirePublicSlot(scope, query, "2026-02-03T08:00:00.000Z", now),
      ),
    ).resolves.toMatchObject({ startsAt: "2026-02-03T08:00:00.000Z" })
    await expect(
      withPublished(db.database, "catalog-test", (scope) =>
        lockAndRequirePublicSlot(scope, query, "2026-02-03T07:00:00.000Z", now),
      ),
    ).rejects.toMatchObject({ code: "CONFLICT" })
    await expect(
      withPublished(db.database, "catalog-test", (scope) =>
        getPublicSlots(scope, { ...query, serviceId: id(7) }, now),
      ),
    ).rejects.toMatchObject({ code: "NOT_FOUND" })
  })
})
