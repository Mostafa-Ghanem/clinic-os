import type { Transaction } from "@clinic-os/db/db"
import { auditLog } from "@clinic-os/db/schema/audit"
import { clinics } from "@clinic-os/db/schema/locations"
import { memberships, providers } from "@clinic-os/db/schema/staff"
import { createTestDatabase, type TestDatabase } from "@clinic-os/db/test"
import { type Id, idSchema } from "@clinic-os/shared/base"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { createApp } from "../../app.ts"
import { type AuthConfig, createIdentity, signIn } from "../auth/instance.ts"
import { registerSettingsRoutes } from "./routes.ts"

const CLINIC_A = "018f0f0f-0000-7000-8000-00000000a001"
const CLINIC_B = "018f0f0f-0000-7000-8000-00000000a002"
const PROVIDER_A = "018f0f0f-0000-7000-8000-00000000a201"
const PROVIDER_B = "018f0f0f-0000-7000-8000-00000000a202"
const AUDIT_TAKEN = "018f0f0f-0000-7000-8000-00000000a301"
const TRUSTED_ORIGIN = "https://clinic.example.test"
const PASSWORD = "Synthetic-settings-password-123"
const authConfig: AuthConfig = {
  trustedOrigin: TRUSTED_ORIGIN,
  secret: "synthetic-settings-secret-with-32-characters",
}
const email = (local: string) =>
  `${local}${String.fromCharCode(64)}example.test`
const settingsA = `/v1/clinics/${CLINIC_A}/settings`
const profileA = `/v1/clinics/${CLINIC_A}/profile`

const ROLES = [
  "owner",
  "doctor",
  "secretary",
  "nurse",
  "accountant",
  "branch_manager",
] as const
type Role = (typeof ROLES)[number]

function toCookieHeader(setCookies: readonly string[]): string {
  return setCookies
    .map((cookie) => cookie.split(";", 1)[0] ?? "")
    .filter((pair) => pair.length > 0)
    .join("; ")
}

interface SendOptions {
  readonly method?: string
  readonly cookie?: string | undefined
  readonly origin?: string
  readonly body?: unknown
}

describe("settings HTTP routes", () => {
  let testDb: TestDatabase
  let app: ReturnType<typeof createApp>
  const cookies: Partial<Record<Role | "outsider" | "ownerB", string>> = {}
  let branchAId = ""
  let roomAId = ""
  let branchBId = ""

  function buildApp(newId?: () => Id) {
    return createApp({
      logger: () => {},
      mountFeatures: (instance) =>
        registerSettingsRoutes(instance, {
          database: testDb.database,
          config: authConfig,
          ...(newId === undefined ? {} : { newId }),
        }),
    })
  }

  function send(
    path: string,
    options: SendOptions = {},
    target = app,
  ): Promise<Response> {
    const headers = new Headers({ origin: options.origin ?? TRUSTED_ORIGIN })
    if (options.cookie !== undefined) headers.set("cookie", options.cookie)
    if (options.body !== undefined) {
      headers.set("content-type", "application/json")
    }
    return Promise.resolve(
      target.request(path, {
        method: options.method ?? "GET",
        headers,
        ...(options.body === undefined
          ? {}
          : { body: JSON.stringify(options.body) }),
      }),
    )
  }

  async function seed(
    clinicId: string,
    work: (tx: Transaction) => Promise<void>,
  ): Promise<void> {
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", clinicId)
      await work(tx)
    })
  }

  async function auditRows(clinicId: string) {
    let rows: { entity: string; action: string; diffJson: unknown }[] = []
    await seed(clinicId, async (tx) => {
      rows = await tx.orm
        .select({
          entity: auditLog.entity,
          action: auditLog.action,
          diffJson: auditLog.diffJson,
        })
        .from(auditLog)
    })
    return rows
  }

  beforeAll(async () => {
    testDb = await createTestDatabase()
    app = buildApp()

    const people = [
      ...ROLES.map((role) => ({ key: role, name: `مستخدم ${role}` })),
      { key: "outsider" as const, name: "خارج العيادة" },
      { key: "ownerB" as const, name: "مالك ب" },
    ]
    const identities = await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      const created: { key: string; id: string; email: string }[] = []
      for (const person of people) {
        const identity = await createIdentity(tx, authConfig, {
          name: person.name,
          email: email(`settings-${person.key}`),
          password: PASSWORD,
        })
        created.push({
          key: person.key,
          id: identity.id,
          email: identity.email,
        })
      }
      return created
    })
    const headers = new Headers({ origin: TRUSTED_ORIGIN })
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      for (const identity of identities) {
        const signed = await signIn(
          tx,
          authConfig,
          { email: identity.email, password: PASSWORD },
          headers,
        )
        cookies[identity.key as keyof typeof cookies] = toCookieHeader(
          signed.cookies,
        )
      }
    })

    for (const [clinicId, name, slug] of [
      [CLINIC_A, "عيادة تجريبية أ", "settings-demo-a"],
      [CLINIC_B, "عيادة تجريبية ب", "settings-demo-b"],
    ] as const) {
      await seed(clinicId, async (tx) => {
        await tx.orm.insert(clinics).values({ id: clinicId, name, slug })
      })
    }

    const userId = (key: string) => {
      const found = identities.find((identity) => identity.key === key)
      if (found === undefined) throw new Error(`missing identity ${key}`)
      return found.id
    }
    await seed(CLINIC_A, async (tx) => {
      await tx.orm.insert(memberships).values(
        ROLES.map((role, index) => ({
          id: `018f0f0f-0000-7000-8000-00000000a1${String(index + 10)}`,
          clinicId: CLINIC_A,
          userId: userId(role),
          role,
        })),
      )
      await tx.orm.insert(providers).values({
        id: PROVIDER_A,
        clinicId: CLINIC_A,
        userId: userId("doctor"),
        displayName: "طبيب تجريبي أ",
      })
    })
    await seed(CLINIC_B, async (tx) => {
      await tx.orm.insert(memberships).values({
        id: "018f0f0f-0000-7000-8000-00000000a120",
        clinicId: CLINIC_B,
        userId: userId("ownerB"),
        role: "owner",
      })
      await tx.orm.insert(providers).values({
        id: PROVIDER_B,
        clinicId: CLINIC_B,
        userId: userId("ownerB"),
        displayName: "طبيب تجريبي ب",
      })
    })
  })

  afterAll(async () => {
    await testDb.close()
  })

  it("rejects anonymous, non-member, secretary and wrong-origin requests", async () => {
    expect((await send(profileA)).status).toBe(401)
    expect((await send(profileA, { cookie: cookies.outsider })).status).toBe(
      403,
    )
    expect(
      (
        await send(settingsA, {
          method: "PATCH",
          cookie: cookies.owner,
          origin: "https://evil.example.test",
          body: { name: "عيادة مرفوضة" },
        })
      ).status,
    ).toBe(403)
    expect(
      (
        await send(settingsA, {
          method: "PATCH",
          cookie: cookies.secretary,
          body: { name: "عيادة مرفوضة" },
        })
      ).status,
    ).toBe(403)
  })

  it("lets the owner rename the clinic and add a branch and consultation room", async () => {
    const renamed = await send(settingsA, {
      method: "PATCH",
      cookie: cookies.owner,
      body: { name: "عيادة تجريبية محدثة" },
    })
    expect(renamed.status).toBe(200)
    expect(await renamed.json()).toMatchObject({
      data: { name: "عيادة تجريبية محدثة" },
    })

    const branch = await send(`/v1/clinics/${CLINIC_A}/branches`, {
      method: "POST",
      cookie: cookies.owner,
      body: {
        name: "فرع اختبار",
        address: "عنوان تجريبي 1",
        phone: "+201012345678",
      },
    })
    expect(branch.status).toBe(201)
    expect(branch.headers.get("location")).toBe(settingsA)
    const branchBody = (await branch.json()) as { data: { id: string } }
    branchAId = idSchema.parse(branchBody.data.id)

    const room = await send(`/v1/clinics/${CLINIC_A}/rooms`, {
      method: "POST",
      cookie: cookies.owner,
      body: {
        branchId: branchAId,
        name: "غرفة استشارة 1",
        kind: "consultation",
      },
    })
    expect(room.status).toBe(201)
    roomAId = idSchema.parse(
      ((await room.json()) as { data: { id: string } }).data.id,
    )

    const settings = await send(settingsA, { cookie: cookies.owner })
    expect(settings.status).toBe(200)
    const body = (await settings.json()) as {
      data: {
        clinic: { name: string }
        branches: { name: string }[]
        rooms: { branchId: string }[]
      }
    }
    expect(body.data.clinic.name).toBe("عيادة تجريبية محدثة")
    expect(body.data.branches.map((item) => item.name)).toContain("فرع اختبار")
    expect(body.data.rooms.map((item) => item.branchId)).toContain(branchAId)
  })

  it("conflicts on duplicate labels in one clinic but not across clinics", async () => {
    const duplicateBranch = await send(`/v1/clinics/${CLINIC_A}/branches`, {
      method: "POST",
      cookie: cookies.owner,
      body: { name: "فرع اختبار" },
    })
    expect(duplicateBranch.status).toBe(409)

    const duplicateRoom = await send(`/v1/clinics/${CLINIC_A}/rooms`, {
      method: "POST",
      cookie: cookies.owner,
      body: { branchId: branchAId, name: "غرفة استشارة 1", kind: "other" },
    })
    expect(duplicateRoom.status).toBe(409)

    const branchB = await send(`/v1/clinics/${CLINIC_B}/branches`, {
      method: "POST",
      cookie: cookies.ownerB,
      body: { name: "فرع اختبار" },
    })
    expect(branchB.status).toBe(201)
    branchBId = idSchema.parse(
      ((await branchB.json()) as { data: { id: string } }).data.id,
    )

    const foreignRoom = await send(`/v1/clinics/${CLINIC_A}/rooms`, {
      method: "POST",
      cookie: cookies.owner,
      body: { branchId: branchBId, name: "غرفة أجنبية", kind: "other" },
    })
    expect(foreignRoom.status).toBe(404)
  })

  it("keeps the room branch fixed and existing room references", async () => {
    const move = await send(`/v1/clinics/${CLINIC_A}/rooms/${roomAId}`, {
      method: "PATCH",
      cookie: cookies.owner,
      body: { branchId: branchBId },
    })
    expect(move.status).toBe(400)

    const renamed = await send(`/v1/clinics/${CLINIC_A}/rooms/${roomAId}`, {
      method: "PATCH",
      cookie: cookies.owner,
      body: { name: "غرفة معدلة" },
    })
    expect(renamed.status).toBe(200)
    expect(await renamed.json()).toMatchObject({
      data: { id: roomAId, branchId: branchAId, name: "غرفة معدلة" },
    })
  })

  it("serves the profile to every active role with exactly the contract keys", async () => {
    for (const role of ROLES) {
      const response = await send(profileA, { cookie: cookies[role] })
      expect(response.status).toBe(200)
      const body = (await response.json()) as {
        data: Record<string, unknown> & {
          branches: Record<string, unknown>[]
        }
      }
      expect(Object.keys(body.data).sort()).toEqual([
        "branches",
        "clinic",
        "providers",
      ])
      expect(body.data.branches.map((item) => item.name)).toContain(
        "فرع اختبار",
      )
      for (const branch of body.data.branches) {
        expect(Object.keys(branch).sort()).toEqual([
          "address",
          "id",
          "name",
          "phone",
        ])
      }
    }
  })

  it("updates provider license only inside the tenant and only for owners", async () => {
    const denied = await send(
      `/v1/clinics/${CLINIC_A}/providers/${PROVIDER_A}`,
      {
        method: "PATCH",
        cookie: cookies.secretary,
        body: { licenseNo: "LIC-TEST-1" },
      },
    )
    expect(denied.status).toBe(403)

    const foreign = await send(
      `/v1/clinics/${CLINIC_A}/providers/${PROVIDER_B}`,
      {
        method: "PATCH",
        cookie: cookies.owner,
        body: { licenseNo: "LIC-TEST-1" },
      },
    )
    expect(foreign.status).toBe(404)

    const updated = await send(
      `/v1/clinics/${CLINIC_A}/providers/${PROVIDER_A}`,
      {
        method: "PATCH",
        cookie: cookies.owner,
        body: { licenseNo: "LIC-TEST-1" },
      },
    )
    expect(updated.status).toBe(200)

    const profile = (await (
      await send(profileA, { cookie: cookies.nurse })
    ).json()) as {
      data: { providers: { id: string; licenseNo: string | null }[] }
    }
    expect(profile.data.providers).toContainEqual(
      expect.objectContaining({ id: PROVIDER_A, licenseNo: "LIC-TEST-1" }),
    )
  })

  it("rejects protected and unknown keys with 400", async () => {
    const currency = await send(settingsA, {
      method: "PATCH",
      cookie: cookies.owner,
      body: { name: "عيادة", currency: "USD" },
    })
    expect(currency.status).toBe(400)

    const publicKey = await send(`/v1/clinics/${CLINIC_A}/branches`, {
      method: "POST",
      cookie: cookies.owner,
      body: { name: "فرع عام", publicBooking: true },
    })
    expect(publicKey.status).toBe(400)
  })

  it("adds no audit for unchanged patches and records field names only", async () => {
    const before = (await auditRows(CLINIC_A)).length
    const unchangedClinic = await send(settingsA, {
      method: "PATCH",
      cookie: cookies.owner,
      body: { name: "عيادة تجريبية محدثة" },
    })
    expect(unchangedClinic.status).toBe(200)
    const unchangedBranch = await send(
      `/v1/clinics/${CLINIC_A}/branches/${branchAId}`,
      {
        method: "PATCH",
        cookie: cookies.owner,
        body: { name: "فرع اختبار" },
      },
    )
    expect(unchangedBranch.status).toBe(200)
    expect((await auditRows(CLINIC_A)).length).toBe(before)

    for (const row of await auditRows(CLINIC_A)) {
      expect(Object.keys(row.diffJson as object)).toEqual(["fields"])
    }
  })

  it("rolls back the branch when its audit row cannot be written", async () => {
    await seed(CLINIC_A, async (tx) => {
      await tx.orm.insert(auditLog).values({
        id: AUDIT_TAKEN,
        clinicId: CLINIC_A,
        entity: "clinic",
        entityId: CLINIC_A,
        action: "update",
        diffJson: { fields: ["name"] },
      })
    })
    const queue = [
      idSchema.parse("018f0f0f-0000-7000-8000-00000000a401"),
      idSchema.parse(AUDIT_TAKEN),
    ]
    const failing = buildApp(() => {
      const next = queue.shift()
      if (next === undefined) throw new Error("id queue exhausted")
      return next
    })
    const response = await send(
      `/v1/clinics/${CLINIC_A}/branches`,
      {
        method: "POST",
        cookie: cookies.owner,
        body: { name: "فرع يفشل" },
      },
      failing,
    )
    expect(response.status).toBeGreaterThanOrEqual(500)

    const settings = (await (
      await send(settingsA, { cookie: cookies.owner })
    ).json()) as {
      data: { branches: { name: string }[] }
    }
    expect(settings.data.branches.map((item) => item.name)).not.toContain(
      "فرع يفشل",
    )
  })

  it("clears branch address and phone when patched with null while leaving omitted fields unchanged", async () => {
    const created = await send(`/v1/clinics/${CLINIC_A}/branches`, {
      method: "POST",
      cookie: cookies.owner,
      body: {
        name: "فرع قابل للمسح",
        address: "عنوان تجريبي",
        phone: "+201000000010",
      },
    })
    expect(created.status).toBe(201)
    const createdBody = (await created.json()) as { data: { id: string } }
    const branchId = createdBody.data.id

    const keepRes = await send(`/v1/clinics/${CLINIC_A}/branches/${branchId}`, {
      method: "PATCH",
      cookie: cookies.owner,
      body: { name: "فرع محدّث" },
    })
    expect(keepRes.status).toBe(200)
    const kept = (await keepRes.json()) as {
      data: { name: string; address: string | null; phone: string | null }
    }
    expect(kept.data).toMatchObject({
      name: "فرع محدّث",
      address: "عنوان تجريبي",
      phone: "+201000000010",
    })

    const clearRes = await send(
      `/v1/clinics/${CLINIC_A}/branches/${branchId}`,
      {
        method: "PATCH",
        cookie: cookies.owner,
        body: { address: null, phone: null },
      },
    )
    expect(clearRes.status).toBe(200)
    const cleared = (await clearRes.json()) as {
      data: { name: string; address: string | null; phone: string | null }
    }
    expect(cleared.data).toMatchObject({
      name: "فرع محدّث",
      address: null,
      phone: null,
    })
  })
})
