import { createTestDatabase, type TestDatabase } from "@clinic-os/db/test"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { createApp } from "../../app.ts"
import { type AuthConfig, signIn } from "../auth/instance.ts"
import { registerOwner } from "../auth/owner.ts"

const TRUSTED_ORIGIN = "https://clinic.example.test"
const PASSWORD = "Synthetic-admin-lane-123"
const AUTH_CONFIG: AuthConfig = {
  trustedOrigin: TRUSTED_ORIGIN,
  secret: "synthetic-admin-lane-secret-with-32-characters",
}
const OWNER_EMAIL = `admin-lane-owner${String.fromCharCode(64)}example.test`
const UNUSED_PROVIDER = "018f0f0f-0000-7000-8000-00000000ab01"

describe("administration lane mounts the real routes", () => {
  let testDb: TestDatabase
  let app: ReturnType<typeof createApp>
  let clinicId = ""
  let cookie = ""

  function send(
    path: string,
    options: {
      readonly method?: string
      readonly body?: unknown
      readonly withCookie?: boolean
    } = {},
  ): Promise<Response> {
    const headers = new Headers({ origin: TRUSTED_ORIGIN })
    if (options.withCookie !== false && cookie !== "") {
      headers.set("cookie", cookie)
    }
    if (options.body !== undefined) {
      headers.set("content-type", "application/json")
    }
    return Promise.resolve(
      app.request(path, {
        method: options.method ?? "GET",
        headers,
        ...(options.body === undefined
          ? {}
          : { body: JSON.stringify(options.body) }),
      }),
    )
  }

  beforeAll(async () => {
    testDb = await createTestDatabase()
    const owner = await registerOwner(testDb.database, AUTH_CONFIG, {
      name: "مالك مسار الإدارة",
      email: OWNER_EMAIL,
      password: PASSWORD,
      clinicName: "عيادة مسار الإدارة",
      clinicSlug: "admin-lane-demo",
    })
    clinicId = owner.clinicId
    const signed = await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      return signIn(
        tx,
        AUTH_CONFIG,
        { email: OWNER_EMAIL, password: PASSWORD },
        new Headers({ origin: TRUSTED_ORIGIN }),
      )
    })
    cookie = (signed.cookies[0]?.split(";", 1)[0] ?? "").trim()
    app = createApp({
      logger: () => {},
      auth: { database: testDb.database, config: AUTH_CONFIG },
    })
  })

  afterAll(async () => {
    await testDb?.close()
  })

  it("serves the owner's administration routes on the real server", async () => {
    const base = `/v1/clinics/${clinicId}`
    expect((await send(`${base}/staff?page=1&pageSize=20`)).status).toBe(200)
    expect((await send(`${base}/staff-directory`)).status).toBe(200)
    expect((await send(`${base}/settings`)).status).toBe(200)
    expect((await send(`${base}/profile`)).status).toBe(200)
    expect((await send(`${base}/audit?page=1&pageSize=20`)).status).toBe(200)
    expect(
      (
        await send(
          `${base}/schedules?providerId=${UNUSED_PROVIDER}&branchId=${UNUSED_PROVIDER}&page=1&pageSize=20`,
        )
      ).status,
    ).toBe(200)
  })

  it("creates a branch and reads it back in the profile", async () => {
    const base = `/v1/clinics/${clinicId}`
    const created = await send(`${base}/branches`, {
      method: "POST",
      body: { name: "الفرع الرئيسي", phone: "+201012345678" },
    })
    expect(created.status).toBe(201)
    const profile = (await (await send(`${base}/profile`)).json()) as {
      data: { branches: { name: string }[] }
    }
    expect(profile.data.branches.map((branch) => branch.name)).toContain(
      "الفرع الرئيسي",
    )
  })

  it("issues an ordinary and a managed invite, then revokes one before acceptance", async () => {
    const base = `/v1/clinics/${clinicId}`
    const ordinary = await send(`${base}/staff-invitations`, {
      method: "POST",
      body: { email: "admin-lane-ordinary@example.test", role: "nurse" },
    })
    expect(ordinary.status).toBe(201)
    const managed = await send(`${base}/staff/managed-invites`, {
      method: "POST",
      body: { email: "admin-lane-managed@example.test", role: "secretary" },
    })
    expect(managed.status).toBe(201)
    const pending = (await (
      await send(`${base}/staff-invitations`)
    ).json()) as {
      data: { id: string; email: string; managed: boolean }[]
    }
    const managedRow = pending.data.find(
      (row) => row.email === "admin-lane-managed@example.test",
    )
    expect(managedRow?.managed).toBe(true)
    expect(JSON.stringify(pending)).not.toMatch(/token/)

    const revoke = await send(
      `${base}/staff-invitations/${managedRow?.id ?? ""}/revoke`,
      { method: "POST" },
    )
    expect(revoke.status).toBe(204)
  })

  it("refuses a managedClinicId in the managed invite body", async () => {
    const response = await send(
      `/v1/clinics/${clinicId}/staff/managed-invites`,
      {
        method: "POST",
        body: {
          email: "admin-lane-injected@example.test",
          role: "nurse",
          managedClinicId: clinicId,
        },
      },
    )
    expect(response.status).toBe(400)
  })

  it("refuses unauthenticated staff reads and an unmounted path stays 404 without auth", async () => {
    expect(
      (await send(`/v1/clinics/${clinicId}/staff`, { withCookie: false }))
        .status,
    ).toBe(401)
    const bare = createApp({ logger: () => {} })
    const response = await bare.request(`/v1/clinics/${clinicId}/settings`)
    expect(response.status).toBe(404)
  })
})
