import { auditLog } from "@clinic-os/db/schema/audit"
import { clinics } from "@clinic-os/db/schema/locations"
import { memberships } from "@clinic-os/db/schema/staff"
import { createTestDatabase, type TestDatabase } from "@clinic-os/db/test"
import { requestIdSchema } from "@clinic-os/shared/base"
import { and, eq } from "drizzle-orm"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { createApp } from "../../app.ts"
import { type AuthConfig, createIdentity, signIn } from "../auth/instance.ts"

const CLINIC_A = "018f0f0f-0000-7000-8000-00000000f001"
const CLINIC_B = "018f0f0f-0000-7000-8000-00000000f002"
const MEMBERSHIP_OWNER_A = "018f0f0f-0000-7000-8000-00000000f101"
const MEMBERSHIP_SECRETARY_A = "018f0f0f-0000-7000-8000-00000000f102"
const MEMBERSHIP_OWNER_B = "018f0f0f-0000-7000-8000-00000000f103"

const TRUSTED_ORIGIN = "https://clinic.example.test"
const PASSWORD = "Synthetic-service-password-123"
const authConfig: AuthConfig = {
  trustedOrigin: TRUSTED_ORIGIN,
  secret: "synthetic-service-secret-with-32-characters",
}
const email = (local: string) =>
  `${local}${String.fromCharCode(64)}example.test`
const servicesA = `/v1/clinics/${CLINIC_A}/services`
const servicesB = `/v1/clinics/${CLINIC_B}/services`

function toCookieHeader(setCookies: readonly string[]): string {
  return setCookies
    .map((cookie) => cookie.split(";", 1)[0] ?? "")
    .filter((pair) => pair.length > 0)
    .join("; ")
}

interface SendOptions {
  readonly method?: string
  readonly cookie?: string
  readonly origin?: string
  readonly body?: unknown
}

describe("service CRUD HTTP routes", () => {
  let testDb: TestDatabase
  let app: ReturnType<typeof createApp>
  let ownerACookie: string
  let secretaryACookie: string
  let ownerBCookie: string
  let serviceId: string

  function send(path: string, options: SendOptions = {}) {
    const headers = new Headers({ origin: options.origin ?? TRUSTED_ORIGIN })
    if (options.cookie !== undefined) headers.set("cookie", options.cookie)
    if (options.body !== undefined) {
      headers.set("content-type", "application/json")
    }
    return app.request(path, {
      method: options.method ?? "GET",
      headers,
      ...(options.body === undefined
        ? {}
        : { body: JSON.stringify(options.body) }),
    })
  }

  const validService = {
    nameAr: "خدمة تجريبية أ",
    kind: "consultation",
    durationMin: 15,
    pricePiastres: 125050,
    onlineVisible: true,
  }

  beforeAll(async () => {
    testDb = await createTestDatabase()
    app = createApp({
      logger: () => {},
      services: { database: testDb.database, config: authConfig },
    })

    const identities = await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      return [
        await createIdentity(tx, authConfig, {
          name: "طبيب أ",
          email: email("svc-owner-a"),
          password: PASSWORD,
        }),
        await createIdentity(tx, authConfig, {
          name: "سكرتيرة أ",
          email: email("svc-secretary-a"),
          password: PASSWORD,
        }),
        await createIdentity(tx, authConfig, {
          name: "طبيب ب",
          email: email("svc-owner-b"),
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
    ownerACookie = cookies[0] ?? ""
    secretaryACookie = cookies[1] ?? ""
    ownerBCookie = cookies[2] ?? ""

    const seeds = [
      { clinicId: CLINIC_A, name: "عيادة تجريبية أ", slug: "svc-demo-a" },
      { clinicId: CLINIC_B, name: "عيادة تجريبية ب", slug: "svc-demo-b" },
    ]
    for (const seed of seeds) {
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
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_A)
      await tx.orm.insert(memberships).values([
        {
          id: MEMBERSHIP_OWNER_A,
          clinicId: CLINIC_A,
          userId: identities[0].id,
          role: "owner",
        },
        {
          id: MEMBERSHIP_SECRETARY_A,
          clinicId: CLINIC_A,
          userId: identities[1].id,
          role: "secretary",
        },
      ])
    })
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_B)
      await tx.orm.insert(memberships).values({
        id: MEMBERSHIP_OWNER_B,
        clinicId: CLINIC_B,
        userId: identities[2].id,
        role: "owner",
      })
    })
  })

  afterAll(async () => {
    await testDb.close()
  })

  it("rejects anonymous, secretary-write and wrong-origin requests", async () => {
    expect((await send(servicesA)).status).toBe(401)
    const list = await send(servicesA, { cookie: secretaryACookie })
    expect(list.status).toBe(200)
    expect(await list.json()).toMatchObject({ data: [], total: 0 })
    const denied = await send(servicesA, {
      method: "POST",
      cookie: secretaryACookie,
      body: validService,
    })
    expect(denied.status).toBe(403)
    const wrongOrigin = await send(servicesA, {
      method: "POST",
      cookie: ownerACookie,
      origin: "https://evil.example.test",
      body: validService,
    })
    expect(wrongOrigin.status).toBe(403)
  })

  it("validates input, creates, and reads services", async () => {
    const invalid = await send(servicesA, {
      method: "POST",
      cookie: ownerACookie,
      body: { ...validService, durationMin: 7 },
    })
    expect(invalid.status).toBe(400)
    expect(await invalid.json()).toMatchObject({
      error: { details: [{ path: "body.durationMin" }] },
    })

    const created = await send(servicesA, {
      method: "POST",
      cookie: ownerACookie,
      body: validService,
    })
    expect(created.status).toBe(201)
    const body = (await created.json()) as {
      data: { id: string; pricePiastres: number }
    }
    serviceId = body.data.id
    expect(body.data.pricePiastres).toBe(125050)
    expect(created.headers.get("Location")).toBe(`${servicesA}/${serviceId}`)

    const list = await send(servicesA, { cookie: ownerACookie })
    expect(await list.json()).toMatchObject({ page: 1, pageSize: 20, total: 1 })
    const one = await send(`${servicesA}/${serviceId}`, {
      cookie: ownerACookie,
    })
    expect(one.status).toBe(200)

    const duplicatePage = await send(`${servicesA}?page=1&page=2`, {
      cookie: ownerACookie,
    })
    expect(duplicatePage.status).toBe(400)
  })

  it("enforces tenant scope and name uniqueness", async () => {
    expect((await send(servicesA, { cookie: ownerBCookie })).status).toBe(403)
    expect(
      (await send(`${servicesB}/${serviceId}`, { cookie: ownerBCookie }))
        .status,
    ).toBe(404)
    const duplicate = await send(servicesA, {
      method: "POST",
      cookie: ownerACookie,
      body: validService,
    })
    expect(duplicate.status).toBe(409)
  })

  it("updates, deletes, and reports fresh request IDs with no-store", async () => {
    const patched = await send(`${servicesA}/${serviceId}`, {
      method: "PATCH",
      cookie: ownerACookie,
      body: { nameEn: null, pricePiastres: 130000 },
    })
    expect(patched.status).toBe(200)
    expect(await patched.json()).toMatchObject({
      data: { nameEn: null, pricePiastres: 130000 },
    })

    const deleted = await send(`${servicesA}/${serviceId}`, {
      method: "DELETE",
      cookie: ownerACookie,
    })
    expect(deleted.status).toBe(204)
    expect(await deleted.text()).toBe("")
    const gone = await send(`${servicesA}/${serviceId}`, {
      cookie: ownerACookie,
    })
    expect(gone.status).toBe(404)

    const first = requestIdSchema.safeParse(gone.headers.get("X-Request-Id"))
    const second = await send(servicesA, { cookie: ownerACookie })
    expect(first.success).toBe(true)
    expect(second.headers.get("X-Request-Id")).not.toBe(
      gone.headers.get("X-Request-Id"),
    )
    expect(second.headers.get("Cache-Control")).toBe("no-store")
  })

  it("writes exactly three audits for successful mutations", async () => {
    const rows = await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_A)
      return tx.orm
        .select({ action: auditLog.action })
        .from(auditLog)
        .where(
          and(eq(auditLog.clinicId, CLINIC_A), eq(auditLog.entity, "service")),
        )
    })
    expect(rows.map((row) => row.action).sort()).toEqual([
      "create",
      "delete",
      "update",
    ])
  })
})
