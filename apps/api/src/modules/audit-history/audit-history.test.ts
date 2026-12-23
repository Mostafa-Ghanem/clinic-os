import { type AuditAction, auditLog } from "@clinic-os/db/schema/audit"
import { clinics } from "@clinic-os/db/schema/locations"
import { memberships } from "@clinic-os/db/schema/staff"
import { createTestDatabase, type TestDatabase } from "@clinic-os/db/test"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { createApp } from "../../app.ts"
import { type AuthConfig, createIdentity, signIn } from "../auth/instance.ts"
import { registerAuditHistoryRoutes } from "./routes.ts"

const CLINIC_A = "018f0f0f-0000-7000-8000-00000000f001"
const CLINIC_B = "018f0f0f-0000-7000-8000-00000000f002"
const TRUSTED_ORIGIN = "https://clinic.example.test"
const PASSWORD = "Synthetic-audit-password-123"
const PRIVATE_MARKER = "SYNTHETIC-PRIVATE-MARKER-7731"
const authConfig: AuthConfig = {
  trustedOrigin: TRUSTED_ORIGIN,
  secret: "synthetic-audit-secret-with-32-characters",
}
const email = (local: string) =>
  `${local}${String.fromCharCode(64)}example.test`
const historyA = `/v1/clinics/${CLINIC_A}/audit`
const historyB = `/v1/clinics/${CLINIC_B}/audit`

// Synthetic v7-shaped ids, one per seeded row or member.
const MEMBER = {
  ownerA: "018f0f0f-0000-7000-8000-00000000f101",
  secretaryA: "018f0f0f-0000-7000-8000-00000000f102",
  doctorA: "018f0f0f-0000-7000-8000-00000000f103",
  accountantA: "018f0f0f-0000-7000-8000-00000000f104",
  ownerB: "018f0f0f-0000-7000-8000-00000000f105",
}
const ROW = {
  cashbox: "018f0f0f-0000-7000-8000-00000000f201",
  visit: "018f0f0f-0000-7000-8000-00000000f202",
  refund: "018f0f0f-0000-7000-8000-00000000f203",
  membership: "018f0f0f-0000-7000-8000-00000000f204",
  legacy: "018f0f0f-0000-7000-8000-00000000f205",
  serviceB: "018f0f0f-0000-7000-8000-00000000f206",
  unreadableB: "018f0f0f-0000-7000-8000-00000000f207",
  medicalViewB: "018f0f0f-0000-7000-8000-00000000f208",
}
const ENTITY_ID = "018f0f0f-0000-7000-8000-00000000f301"

function toCookieHeader(setCookies: readonly string[]): string {
  return setCookies
    .map((cookie) => cookie.split(";", 1)[0] ?? "")
    .filter((pair) => pair.length > 0)
    .join("; ")
}

describe("redacted audit history", () => {
  let testDb: TestDatabase
  let app: ReturnType<typeof createApp>
  let ownerCookie: string
  let secretaryCookie: string
  let doctorCookie: string
  let accountantCookie: string
  let ownerBCookie: string

  function get(path: string, cookie?: string) {
    const headers = new Headers({ origin: TRUSTED_ORIGIN })
    if (cookie !== undefined) headers.set("cookie", cookie)
    return app.request(path, { method: "GET", headers })
  }

  beforeAll(async () => {
    testDb = await createTestDatabase()
    app = createApp({
      logger: () => {},
      mountFeatures: (mounted) =>
        registerAuditHistoryRoutes(mounted, {
          database: testDb.database,
          config: authConfig,
        }),
    })

    const identities = await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      return [
        await createIdentity(tx, authConfig, {
          name: "مالك أ",
          email: email("audit-owner-a"),
          password: PASSWORD,
        }),
        await createIdentity(tx, authConfig, {
          name: "سكرتيرة أ",
          email: email("audit-secretary-a"),
          password: PASSWORD,
        }),
        await createIdentity(tx, authConfig, {
          name: "طبيب أ",
          email: email("audit-doctor-a"),
          password: PASSWORD,
        }),
        await createIdentity(tx, authConfig, {
          name: "محاسب أ",
          email: email("audit-accountant-a"),
          password: PASSWORD,
        }),
        await createIdentity(tx, authConfig, {
          name: "مالك ب",
          email: email("audit-owner-b"),
          password: PASSWORD,
        }),
      ] as const
    })
    const headers = new Headers({ origin: TRUSTED_ORIGIN })
    const cookies = await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      const result: string[] = []
      for (const identity of identities) {
        const signed = await signIn(
          tx,
          authConfig,
          { email: identity.email, password: PASSWORD },
          headers,
        )
        result.push(toCookieHeader(signed.cookies))
      }
      return result
    })
    ownerCookie = cookies[0] ?? ""
    secretaryCookie = cookies[1] ?? ""
    doctorCookie = cookies[2] ?? ""
    accountantCookie = cookies[3] ?? ""
    ownerBCookie = cookies[4] ?? ""

    for (const seed of [
      { clinicId: CLINIC_A, name: "عيادة تجريبية أ", slug: "audit-demo-a" },
      { clinicId: CLINIC_B, name: "عيادة تجريبية ب", slug: "audit-demo-b" },
    ]) {
      await testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", seed.clinicId)
        await tx.orm.insert(clinics).values({
          id: seed.clinicId,
          name: seed.name,
          slug: seed.slug,
        })
      })
    }

    const members = [
      [CLINIC_A, MEMBER.ownerA, identities[0].id, "owner"],
      [CLINIC_A, MEMBER.secretaryA, identities[1].id, "secretary"],
      [CLINIC_A, MEMBER.doctorA, identities[2].id, "doctor"],
      [CLINIC_A, MEMBER.accountantA, identities[3].id, "accountant"],
      [CLINIC_B, MEMBER.ownerB, identities[4].id, "owner"],
    ] as const
    for (const [clinicId, id, userId, role] of members) {
      await testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", clinicId)
        await tx.orm.insert(memberships).values({ id, clinicId, userId, role })
      })
    }

    // Rows are seeded directly so this packet does not wait for the writers.
    const actorA = identities[0].id
    const seedA: readonly {
      readonly id: string
      readonly createdAt: string
      readonly entity: string
      readonly action: AuditAction
      readonly diffJson: Record<string, unknown>
    }[] = [
      {
        id: ROW.cashbox,
        createdAt: "2026-01-04T10:00:00.000Z",
        entity: "cashbox_session",
        action: "update",
        diffJson: { differencePiastres: -10, version: 2 },
      },
      {
        id: ROW.visit,
        createdAt: "2026-01-05T08:00:00.000Z",
        entity: "visit",
        action: "update",
        diffJson: { fields: ["notes"], version: 3, itemCount: 1 },
      },
      {
        id: ROW.refund,
        createdAt: "2026-01-06T09:00:00.000Z",
        entity: "payment_refund",
        action: "create",
        diffJson: { amountPiastres: 150000, method: "cash" },
      },
      {
        id: ROW.membership,
        createdAt: "2026-01-06T22:00:00.000Z",
        entity: "membership",
        action: "update",
        diffJson: { role: "secretary" },
      },
      {
        id: ROW.legacy,
        createdAt: "2026-01-07T22:00:00.000Z",
        entity: "patient",
        action: "update",
        diffJson: {
          version: 2,
          privateMarker: PRIVATE_MARKER,
          reason: PRIVATE_MARKER,
        },
      },
    ]
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_A)
      await tx.orm.insert(auditLog).values(
        seedA.map((row) => ({
          id: row.id,
          clinicId: CLINIC_A,
          actorId: actorA,
          entity: row.entity,
          entityId: ENTITY_ID,
          action: row.action,
          diffJson: row.diffJson,
          createdAt: row.createdAt,
        })),
      )
    })

    // Clinic B holds a service change, an unreadable row and a medical view.
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_B)
      await tx.orm.insert(auditLog).values([
        {
          id: ROW.serviceB,
          clinicId: CLINIC_B,
          actorId: identities[4].id,
          entity: "service",
          entityId: ENTITY_ID,
          action: "update",
          diffJson: {
            before: { nameAr: "خدمة أ", pricePiastres: 1000, durationMin: 15 },
            after: {
              nameAr: "خدمة أ",
              pricePiastres: 1500,
              durationMin: 15,
              privateMarker: PRIVATE_MARKER,
            },
          },
          createdAt: "2026-01-02T10:00:00.000Z",
        },
        {
          id: ROW.unreadableB,
          clinicId: CLINIC_B,
          actorId: identities[4].id,
          entity: "visit",
          entityId: ENTITY_ID,
          action: "update",
          diffJson: { version: "three", fields: [42] },
          createdAt: "2026-01-03T10:00:00.000Z",
        },
        {
          id: ROW.medicalViewB,
          clinicId: CLINIC_B,
          actorId: identities[4].id,
          entity: "medical_file_view",
          entityId: ENTITY_ID,
          action: "create",
          diffJson: { source: "visits" },
          createdAt: "2026-01-03T11:00:00.000Z",
        },
      ])
    })
  })

  afterAll(async () => {
    await testDb.close()
  })

  it("lists five rows newest first with redacted summaries", async () => {
    const response = await get(historyA, ownerCookie)
    expect(response.status).toBe(200)
    const text = await response.text()
    expect(text).not.toContain(PRIVATE_MARKER)
    const body = JSON.parse(text) as {
      data: { id: string; entity: string; summary: unknown }[]
      page: number
      pageSize: number
      total: number
    }
    expect(body.total).toBe(5)
    expect(body.page).toBe(1)
    expect(body.pageSize).toBe(20)
    expect(body.data.map((row) => row.id)).toEqual([
      ROW.legacy,
      ROW.membership,
      ROW.refund,
      ROW.visit,
      ROW.cashbox,
    ])
    const byId = Object.fromEntries(body.data.map((row) => [row.id, row]))
    expect(byId[ROW.visit]?.summary).toEqual({
      fields: ["notes"],
      version: 3,
      itemCount: 1,
    })
    expect(byId[ROW.refund]?.summary).toEqual({
      amountPiastres: 150000,
      method: "cash",
    })
    expect(byId[ROW.cashbox]?.summary).toEqual({
      differencePiastres: -10,
      version: 2,
    })
    expect(byId[ROW.membership]?.summary).toEqual({ role: "secretary" })
    expect(byId[ROW.legacy]?.summary).toEqual({ version: 2 })
  })

  it("filters by entity, pages with one snapshot total, and filters by Cairo day", async () => {
    const byEntity = (await (
      await get(`${historyA}?entity=payment_refund`, ownerCookie)
    ).json()) as { data: { id: string }[]; total: number }
    expect(byEntity.data.map((row) => row.id)).toEqual([ROW.refund])
    expect(byEntity.total).toBe(1)

    const page3 = (await (
      await get(`${historyA}?page=3&pageSize=2`, ownerCookie)
    ).json()) as { data: { id: string }[]; total: number }
    expect(page3.data.map((row) => row.id)).toEqual([ROW.cashbox])
    expect(page3.total).toBe(5)

    // 2026-01-06T22:00Z is Jan 7 in Cairo, and 2026-01-07T22:00Z is not.
    const cairoDay = (await (
      await get(`${historyA}?date=2026-01-07`, ownerCookie)
    ).json()) as { data: { id: string }[]; total: number }
    expect(cairoDay.data.map((row) => row.id)).toEqual([ROW.membership])
    expect(cairoDay.total).toBe(1)
  })

  it("denies anonymous, non-owner staff and a foreign owner, and rejects repeated keys", async () => {
    expect((await get(historyA)).status).toBe(401)
    expect((await get(historyA, secretaryCookie)).status).toBe(403)
    expect((await get(historyA, doctorCookie)).status).toBe(403)
    expect((await get(historyA, accountantCookie)).status).toBe(403)
    expect((await get(historyA, ownerBCookie)).status).toBe(403)
    expect(
      (await get(`${historyA}?entity=visit&entity=patient`, ownerCookie))
        .status,
    ).toBe(400)
    expect(
      (await get(`${historyA}?entity=medical_file_view`, ownerCookie)).status,
    ).toBe(400)
  })

  it("shows the owner only their own clinic and redacts service and unreadable rows", async () => {
    const response = await get(historyB, ownerBCookie)
    expect(response.status).toBe(200)
    const text = await response.text()
    expect(text).not.toContain(PRIVATE_MARKER)
    expect(text).not.toContain("1500")
    expect(text).not.toContain(ROW.legacy)
    const body = JSON.parse(text) as {
      data: { id: string; summary: unknown }[]
      total: number
    }
    expect(body.total).toBe(2)
    const byId = Object.fromEntries(body.data.map((row) => [row.id, row]))
    expect(byId[ROW.serviceB]?.summary).toEqual({
      fields: ["pricePiastres", "privateMarker"],
    })
    expect(byId[ROW.unreadableB]?.summary).toEqual({})
    expect(body.data.some((row) => row.id === ROW.medicalViewB)).toBe(false)
  })
})
