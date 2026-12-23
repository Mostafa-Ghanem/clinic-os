import { clinics } from "@clinic-os/db/schema/locations"
import { memberships } from "@clinic-os/db/schema/staff"
import { createTestDatabase, type TestDatabase } from "@clinic-os/db/test"
import { requestIdSchema } from "@clinic-os/shared/base"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { createApp } from "../../app.ts"
import { type AuthConfig, createIdentity, signIn } from "../auth/instance.ts"
import { registerPatientRoutes } from "./routes.ts"

const CLINIC_A = "018f0f0f-0000-7000-8000-00000000f001"
const CLINIC_B = "018f0f0f-0000-7000-8000-00000000f002"
const TRUSTED_ORIGIN = "https://clinic.example.test"
const PASSWORD = "Synthetic-patient-password-123"
const authConfig: AuthConfig = {
  trustedOrigin: TRUSTED_ORIGIN,
  secret: "synthetic-patient-secret-with-32-characters",
}
const email = (local: string) =>
  `${local}${String.fromCharCode(64)}example.test`
const patientsA = `/v1/clinics/${CLINIC_A}/patients`
const patientsB = `/v1/clinics/${CLINIC_B}/patients`

function toCookieHeader(setCookies: readonly string[]): string {
  return setCookies
    .map((cookie) => cookie.split(";", 1)[0] ?? "")
    .filter((pair) => pair.length > 0)
    .join("; ")
}

interface SendOptions {
  readonly method?: string | undefined
  readonly cookie?: string | undefined
  readonly origin?: string | undefined
  readonly body?: unknown
}

const validPatient = {
  fullName: "مريض اختبار",
  sex: "female",
  birthDate: "2000-05-05",
  phoneE164: "+201000000001",
  nationalId: "00000000000010",
}

describe("patient HTTP routes", () => {
  let testDb: TestDatabase
  let app: ReturnType<typeof createApp>
  const cookies: Record<string, string> = {}
  const userIds: Record<string, string> = {}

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

  async function auditCount(): Promise<number> {
    const result = await testDb.admin.query<{ n: string }>(
      "SELECT count(*)::text AS n FROM audit_log WHERE clinic_id = $1 AND entity = 'patient'",
      [CLINIC_A],
    )
    return Number(result.rows[0]?.n ?? 0)
  }

  beforeAll(async () => {
    testDb = await createTestDatabase()
    app = createApp({
      logger: () => {},
      mountFeatures: (instance) =>
        registerPatientRoutes(instance, {
          database: testDb.database,
          config: authConfig,
        }),
    })

    const people = [
      ["owner-a", "مالك أ"],
      ["secretary-a", "سكرتيرة أ"],
      ["nurse-a", "ممرضة أ"],
      ["accountant-a", "محاسب أ"],
      ["owner-b", "مالك ب"],
    ] as const
    const identities = await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      const result: Array<{ id: string; email: string }> = []
      for (const [local, name] of people) {
        result.push(
          await createIdentity(tx, authConfig, {
            name,
            email: email(`pat-${local}`),
            password: PASSWORD,
          }),
        )
      }
      return result
    })
    const headers = new Headers({ origin: TRUSTED_ORIGIN })
    const signedIn = await testDb.database.transaction(async (tx) => {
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
    people.forEach(([local], index) => {
      cookies[local] = signedIn[index] ?? ""
      userIds[local] = identities[index]?.id ?? ""
    })

    for (const [clinicId, name, slug] of [
      [CLINIC_A, "عيادة مرضى أ", "pat-http-a"],
      [CLINIC_B, "عيادة مرضى ب", "pat-http-b"],
    ] as const) {
      await testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", clinicId)
        await tx.orm.insert(clinics).values({ id: clinicId, name, slug })
      })
    }
    const rows = [
      [CLINIC_A, "owner-a", "owner", "018f0f0f-0000-7000-8000-00000000f301"],
      [
        CLINIC_A,
        "secretary-a",
        "secretary",
        "018f0f0f-0000-7000-8000-00000000f302",
      ],
      [CLINIC_A, "nurse-a", "nurse", "018f0f0f-0000-7000-8000-00000000f303"],
      [
        CLINIC_A,
        "accountant-a",
        "accountant",
        "018f0f0f-0000-7000-8000-00000000f304",
      ],
      [CLINIC_B, "owner-b", "owner", "018f0f0f-0000-7000-8000-00000000f305"],
    ] as const
    for (const [clinicId, local, role, membershipId] of rows) {
      await testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", clinicId)
        await tx.orm.insert(memberships).values({
          id: membershipId,
          clinicId,
          userId: userIds[local] ?? "",
          role,
        })
      })
    }
  })

  afterAll(async () => {
    await testDb.close()
  })

  it("enforces anonymous, role, origin and tenant boundaries", async () => {
    expect((await send(patientsA)).status).toBe(401)
    expect(
      (await send(patientsA, { cookie: cookies["accountant-a"] })).status,
    ).toBe(403)
    expect((await send(patientsA, { cookie: cookies["nurse-a"] })).status).toBe(
      200,
    )
    const nurseWrite = await send(patientsA, {
      method: "POST",
      cookie: cookies["nurse-a"],
      body: validPatient,
    })
    expect(nurseWrite.status).toBe(403)
    const wrongOrigin = await send(patientsA, {
      method: "POST",
      cookie: cookies["secretary-a"],
      origin: "https://evil.example.test",
      body: validPatient,
    })
    expect(wrongOrigin.status).toBe(403)
    expect(
      (await send(patientsB, { cookie: cookies["secretary-a"] })).status,
    ).toBe(403)
  })

  it("creates, lists and reads a patient with the public DTO only", async () => {
    const created = await send(patientsA, {
      method: "POST",
      cookie: cookies["secretary-a"],
      body: validPatient,
    })
    expect(created.status).toBe(201)
    expect(created.headers.get("cache-control")).toBe("no-store")
    const createdBody = (await created.json()) as {
      data: Record<string, unknown>
    }
    const patientId = String(createdBody.data.id)
    expect(created.headers.get("location")).toBe(`${patientsA}/${patientId}`)
    expect(Object.keys(createdBody.data).sort()).toEqual(
      [
        "address",
        "bloodGroup",
        "birthDate",
        "createdAt",
        "emergencyContact",
        "fullName",
        "id",
        "nationalId",
        "phoneE164",
        "sex",
        "updatedAt",
      ].sort(),
    )

    const list = await send(patientsA, { cookie: cookies["secretary-a"] })
    expect(await list.json()).toMatchObject({ total: 1, page: 1, pageSize: 20 })
    const one = await send(`${patientsA}/${patientId}`, {
      cookie: cookies["nurse-a"],
    })
    expect(one.status).toBe(200)
    expect(
      requestIdSchema.safeParse(one.headers.get("x-request-id")).success,
    ).toBe(true)
    expect(await auditCount()).toBe(1)
  })

  it("maps duplicate national IDs to 409 and keeps advisory duplicates audit-free", async () => {
    const conflict = await send(patientsA, {
      method: "POST",
      cookie: cookies["secretary-a"],
      body: { ...validPatient, phoneE164: null },
    })
    expect(conflict.status).toBe(409)

    const before = await auditCount()
    const matches = await send(`${patientsA}/duplicates`, {
      method: "POST",
      cookie: cookies["secretary-a"],
      origin: TRUSTED_ORIGIN,
      body: {
        fullName: "شخص آخر",
        birthDate: null,
        phoneE164: "+201000000001",
        nationalId: null,
      },
    })
    expect(matches.status).toBe(200)
    expect(await matches.json()).toMatchObject({
      data: [{ fullName: validPatient.fullName, matchedOn: ["phoneE164"] }],
    })
    expect(await auditCount()).toBe(before)
  })

  it("updates with a null phone and then finds no phone duplicate", async () => {
    const list = await send(patientsA, { cookie: cookies["secretary-a"] })
    const body = (await list.json()) as { data: Array<{ id: string }> }
    const patientId = body.data[0]?.id ?? ""

    const cleared = await send(`${patientsA}/${patientId}`, {
      method: "PATCH",
      cookie: cookies["secretary-a"],
      body: { phoneE164: null },
    })
    expect(cleared.status).toBe(200)
    expect(await cleared.json()).toMatchObject({ data: { phoneE164: null } })

    const matches = await send(`${patientsA}/duplicates`, {
      method: "POST",
      cookie: cookies["secretary-a"],
      body: {
        fullName: "شخص آخر",
        birthDate: null,
        phoneE164: "+201000000001",
        nationalId: null,
      },
    })
    expect(await matches.json()).toEqual({ data: [] })
    const empty = await send(`${patientsA}/${patientId}`, {
      method: "PATCH",
      cookie: cookies["secretary-a"],
      body: {},
    })
    expect(empty.status).toBe(400)
  })

  it("rejects repeated and stray query keys with 400", async () => {
    expect(
      (await send(`${patientsA}?q=a&q=b`, { cookie: cookies["secretary-a"] }))
        .status,
    ).toBe(400)
    expect(
      (await send(`${patientsA}?foo=1`, { cookie: cookies["secretary-a"] }))
        .status,
    ).toBe(400)
  })

  it("keeps clinic B sessions out of clinic A and hides foreign patient IDs", async () => {
    const list = await send(patientsA, { cookie: cookies["secretary-a"] })
    const body = (await list.json()) as { data: Array<{ id: string }> }
    const patientId = body.data[0]?.id ?? ""
    expect((await send(patientsA, { cookie: cookies["owner-b"] })).status).toBe(
      403,
    )
    expect(
      (await send(`${patientsB}/${patientId}`, { cookie: cookies["owner-b"] }))
        .status,
    ).toBe(404)
  })
})
