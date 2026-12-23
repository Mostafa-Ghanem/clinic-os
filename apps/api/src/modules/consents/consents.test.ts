import { clinics } from "@clinic-os/db/schema/locations"
import { patients } from "@clinic-os/db/schema/patients"
import { memberships } from "@clinic-os/db/schema/staff"
import { createTestDatabase, type TestDatabase } from "@clinic-os/db/test"
import type { Id } from "@clinic-os/shared/base"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { createApp } from "../../app.ts"
import { type AuthConfig, createIdentity, signIn } from "../auth/instance.ts"
import { registerConsentRoutes } from "./routes.ts"

function id(n: number): Id {
  return `018f0f0f-0000-7000-8000-${n.toString(16).padStart(12, "0")}`
}

const CLINIC_A = id(0xf001)
const CLINIC_B = id(0xf002)
const MINOR = id(0xf501)
const ADULT = id(0xf502)
const LEAP = id(0xf503)
const NO_DOB = id(0xf504)
const FUTURE = id(0xf505)
const FOREIGN_B = id(0xf601)
const TRUSTED_ORIGIN = "https://clinic.example.test"
const PASSWORD = "Synthetic-consent-password-123"
const authConfig: AuthConfig = {
  trustedOrigin: TRUSTED_ORIGIN,
  secret: "synthetic-consent-secret-with-32-characters",
}
const email = (local: string) => `${local}@example.test`
const consentsA = (patient: Id) =>
  `/v1/clinics/${CLINIC_A}/patients/${patient}/consents`
const CANONICAL_ITEMS = [
  { key: "care", accepted: true },
  { key: "records", accepted: true },
  { key: "contact", accepted: false },
  { key: "attachments", accepted: true },
  { key: "acknowledgment", accepted: true },
] as const

let testDb: TestDatabase
let clockInstant = "2026-12-22T22:00:00.000Z"
let nextCounter = 0x9000
let calls = 0
let badCallIndex = -1

function freshId(): Id {
  calls += 1
  if (calls - 1 === badCallIndex) return "not-a-uuid" as Id
  nextCounter += 1
  return id(nextCounter)
}

function toCookieHeader(setCookies: readonly string[]): string {
  return setCookies
    .map((cookie) => cookie.split(";", 1)[0] ?? "")
    .filter((pair) => pair.length > 0)
    .join("; ")
}

describe("versioned consents", () => {
  const cookies: Record<string, string> = {}
  const userIds: Record<string, Id> = {}
  let app: ReturnType<typeof createApp>

  interface SendOptions {
    readonly method?: string | undefined
    readonly cookie?: string | null | undefined
    readonly origin?: string | undefined
    readonly body?: unknown
  }

  async function send(path: string, options: SendOptions = {}) {
    const headers = new Headers({ origin: options.origin ?? TRUSTED_ORIGIN })
    if (options.cookie) headers.set("cookie", options.cookie)
    if (options.body !== undefined)
      headers.set("content-type", "application/json")
    return app.request(path, {
      method: options.method ?? "GET",
      headers,
      ...(options.body === undefined
        ? {}
        : { body: JSON.stringify(options.body) }),
    })
  }

  async function consentCount(patient: Id): Promise<number> {
    const result = await testDb.admin.query<{ n: string }>(
      "SELECT count(*)::text AS n FROM consents WHERE patient_id = $1",
      [patient],
    )
    return Number(result.rows[0]?.n ?? 0)
  }

  beforeAll(async () => {
    testDb = await createTestDatabase()
    app = createApp({
      logger: () => {},
      mountFeatures: (instance) =>
        registerConsentRoutes(instance, {
          database: testDb.database,
          config: authConfig,
          clock: () => new Date(clockInstant),
          newId: freshId,
        }),
    })

    const people = [
      ["owner-a", "مالك أ"],
      ["doctor-a", "طبيب أ"],
      ["nurse-a", "ممرضة أ"],
      ["secretary-a", "سكرتيرة أ"],
      ["owner-b", "مالك ب"],
    ] as const
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      for (const [local, name] of people) {
        const identity = await createIdentity(tx, authConfig, {
          name,
          email: email(`cons-${local}`),
          password: PASSWORD,
        })
        const signed = await signIn(
          tx,
          authConfig,
          { email: identity.email, password: PASSWORD },
          new Headers({ origin: TRUSTED_ORIGIN }),
        )
        cookies[local] = toCookieHeader(signed.cookies)
        userIds[local] = identity.id
      }
    })

    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_A)
      await tx.orm
        .insert(clinics)
        .values({ id: CLINIC_A, name: "عيادة أ", slug: "cons-a" })
      await tx.orm.insert(memberships).values([
        {
          id: id(0xf701),
          clinicId: CLINIC_A,
          userId: userIds["owner-a"] ?? "",
          role: "owner",
        },
        {
          id: id(0xf702),
          clinicId: CLINIC_A,
          userId: userIds["doctor-a"] ?? "",
          role: "doctor",
        },
        {
          id: id(0xf703),
          clinicId: CLINIC_A,
          userId: userIds["nurse-a"] ?? "",
          role: "nurse",
        },
        {
          id: id(0xf704),
          clinicId: CLINIC_A,
          userId: userIds["secretary-a"] ?? "",
          role: "secretary",
        },
      ])
      await tx.orm.insert(patients).values([
        {
          id: MINOR,
          clinicId: CLINIC_A,
          fullName: "قاصر تجريبي",
          fullNameNormalized: "قاصر تجريبي",
          sex: "unknown",
          birthDate: "2008-12-24",
        },
        {
          id: ADULT,
          clinicId: CLINIC_A,
          fullName: "بالغ تجريبي",
          fullNameNormalized: "بالغ تجريبي",
          sex: "unknown",
          birthDate: "2008-12-23",
        },
        {
          id: LEAP,
          clinicId: CLINIC_A,
          fullName: "ليب تجريبي",
          fullNameNormalized: "ليب تجريبي",
          sex: "unknown",
          birthDate: "2008-02-29",
        },
        {
          id: NO_DOB,
          clinicId: CLINIC_A,
          fullName: "بلا تاريخ",
          fullNameNormalized: "بلا تاريخ",
          sex: "unknown",
          birthDate: null,
        },
        {
          id: FUTURE,
          clinicId: CLINIC_A,
          fullName: "مستقبلي تجريبي",
          fullNameNormalized: "مستقبلي تجريبي",
          sex: "unknown",
          birthDate: "2030-01-01",
        },
      ])
    })
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_B)
      await tx.orm
        .insert(clinics)
        .values({ id: CLINIC_B, name: "عيادة ب", slug: "cons-b" })
      await tx.orm.insert(memberships).values({
        id: id(0xf705),
        clinicId: CLINIC_B,
        userId: userIds["owner-b"] ?? "",
        role: "owner",
      })
      await tx.orm.insert(patients).values({
        id: FOREIGN_B,
        clinicId: CLINIC_B,
        fullName: "مريض ب",
        fullNameNormalized: "مريض ب",
        sex: "unknown",
      })
    })
  })

  afterAll(async () => {
    await testDb.close()
  })

  it("derives the guardian rule from the Cairo calendar date", async () => {
    clockInstant = "2026-12-22T22:00:00.000Z" // Cairo 2026-12-23
    const minorNoGuardian = await send(consentsA(MINOR), {
      method: "POST",
      cookie: cookies["doctor-a"],
      body: { version: 1, items: [...CANONICAL_ITEMS] },
    })
    expect(minorNoGuardian.status).toBe(400)
    expect(await minorNoGuardian.json()).toMatchObject({
      error: { details: [{ path: "body.guardianName", code: "required" }] },
    })

    const minor = await send(consentsA(MINOR), {
      method: "POST",
      cookie: cookies["doctor-a"],
      body: {
        version: 1,
        items: [...CANONICAL_ITEMS],
        guardianName: "ولي أمر تجريبي",
      },
    })
    expect(minor.status).toBe(201)
    expect(minor.headers.get("cache-control")).toBe("no-store")
    const minorBody = (await minor.json()) as { data: Record<string, unknown> }
    expect(minorBody.data).toMatchObject({
      patientId: MINOR,
      version: 1,
      signedBy: "ولي أمر تجريبي",
      guardianName: "ولي أمر تجريبي",
      fileId: null,
    })

    const adult = await send(consentsA(ADULT), {
      method: "POST",
      cookie: cookies["doctor-a"],
      body: { version: 1, items: [...CANONICAL_ITEMS] },
    })
    expect(adult.status).toBe(201)
    expect(await adult.json()).toMatchObject({
      data: { signedBy: "بالغ تجريبي", guardianName: null },
    })
    const adultWithGuardian = await send(consentsA(ADULT), {
      method: "POST",
      cookie: cookies["doctor-a"],
      body: { version: 1, items: [...CANONICAL_ITEMS], guardianName: "ولي" },
    })
    expect(adultWithGuardian.status).toBe(400)
  })

  it("treats a February 29 birthday as adult from March 1 in non-leap years", async () => {
    clockInstant = "2026-02-28T12:00:00.000Z" // Cairo 2026-02-28
    const beforeAnniversary = await send(consentsA(LEAP), {
      method: "POST",
      cookie: cookies["doctor-a"],
      body: { version: 1, items: [...CANONICAL_ITEMS] },
    })
    expect(beforeAnniversary.status).toBe(400)
    clockInstant = "2026-03-01T12:00:00.000Z" // Cairo 2026-03-01
    const onAnniversary = await send(consentsA(LEAP), {
      method: "POST",
      cookie: cookies["doctor-a"],
      body: { version: 1, items: [...CANONICAL_ITEMS] },
    })
    expect(onAnniversary.status).toBe(201)
    clockInstant = "2026-12-22T22:00:00.000Z"
  })

  it("rejects missing or future birth dates, bad items and unknown versions", async () => {
    const noDob = await send(consentsA(NO_DOB), {
      method: "POST",
      cookie: cookies["doctor-a"],
      body: { version: 1, items: [...CANONICAL_ITEMS] },
    })
    expect(noDob.status).toBe(400)
    expect(await noDob.json()).toMatchObject({
      error: {
        details: [{ path: "body.guardianName", code: "birth_date_required" }],
      },
    })
    const future = await send(consentsA(FUTURE), {
      method: "POST",
      cookie: cookies["doctor-a"],
      body: { version: 1, items: [...CANONICAL_ITEMS] },
    })
    expect(future.status).toBe(400)
    const duplicate = [
      ...CANONICAL_ITEMS.slice(0, 4),
      { key: "care", accepted: true },
    ]
    const missing = CANONICAL_ITEMS.slice(0, 4)
    const unknown = [
      ...CANONICAL_ITEMS.slice(0, 4),
      { key: "other", accepted: true },
    ]
    for (const items of [duplicate, missing, unknown]) {
      const response = await send(consentsA(ADULT), {
        method: "POST",
        cookie: cookies["doctor-a"],
        body: { version: 1, items },
      })
      expect(response.status).toBe(400)
    }
    const versionTwo = await send(consentsA(ADULT), {
      method: "POST",
      cookie: cookies["doctor-a"],
      body: { version: 2, items: [...CANONICAL_ITEMS] },
    })
    expect(versionTwo.status).toBe(400)
    const fileId = await send(consentsA(ADULT), {
      method: "POST",
      cookie: cookies["doctor-a"],
      body: { version: 1, items: [...CANONICAL_ITEMS], fileId: id(0xf999) },
    })
    expect(fileId.status).toBe(400)
  })

  it("stores five items in canonical order, including contact false, and reads them back", async () => {
    const shuffled = [...CANONICAL_ITEMS].reverse()
    const created = await send(consentsA(ADULT), {
      method: "POST",
      cookie: cookies["doctor-a"],
      body: { version: 1, items: shuffled },
    })
    expect(created.status).toBe(201)
    const location = created.headers.get("location") ?? ""
    const body = (await created.json()) as {
      data: { id: string; items: unknown }
    }
    expect(body.data.items).toEqual([...CANONICAL_ITEMS])
    expect(location.endsWith(`/consents/${body.data.id}`)).toBe(true)

    const one = await send(`${consentsA(ADULT)}/${body.data.id}`, {
      cookie: cookies["nurse-a"],
    })
    expect(one.status).toBe(200)
    expect(await one.json()).toMatchObject({
      data: { id: body.data.id, items: [...CANONICAL_ITEMS] },
    })

    const list = await send(consentsA(ADULT), { cookie: cookies["nurse-a"] })
    expect(await list.json()).toMatchObject({ page: 1, pageSize: 20 })
  })

  it("enforces roles, origin and tenant boundaries", async () => {
    expect(
      (await send(consentsA(ADULT), { cookie: cookies["secretary-a"] })).status,
    ).toBe(403)
    expect(
      (await send(consentsA(ADULT), { cookie: cookies["nurse-a"] })).status,
    ).toBe(200)
    expect(
      (
        await send(consentsA(ADULT), {
          method: "POST",
          cookie: cookies["nurse-a"],
          body: { version: 1, items: [...CANONICAL_ITEMS] },
        })
      ).status,
    ).toBe(403)
    expect(
      (
        await send(consentsA(ADULT), {
          method: "POST",
          cookie: cookies["doctor-a"],
          origin: "https://evil.example.test",
          body: { version: 1, items: [...CANONICAL_ITEMS] },
        })
      ).status,
    ).toBe(403)
    expect(
      (
        await send(`/v1/clinics/${CLINIC_B}/patients/${ADULT}/consents`, {
          cookie: cookies["owner-b"],
        })
      ).status,
    ).toBe(404)
    expect(
      (
        await send(`/v1/clinics/${CLINIC_B}/patients/${FOREIGN_B}/consents`, {
          cookie: cookies["doctor-a"],
        })
      ).status,
    ).toBe(403)
    const list = await send(consentsA(ADULT), { cookie: cookies["doctor-a"] })
    const listBody = (await list.json()) as { data: Array<{ id: string }> }
    const otherPatient = await send(consentsA(MINOR), {
      cookie: cookies["doctor-a"],
    })
    const otherBody = (await otherPatient.json()) as {
      data: Array<{ id: string }>
    }
    const adultConsent = listBody.data[0]?.id ?? ""
    expect(
      (
        await send(`${consentsA(MINOR)}/${adultConsent}`, {
          cookie: cookies["doctor-a"],
        })
      ).status,
    ).toBe(404)
    expect(otherBody.data.map((row) => row.id)).not.toContain(adultConsent)
  })

  it("records a medical access row on each successful read", async () => {
    const before = await testDb.admin.query<{ n: string }>(
      "SELECT count(*)::text AS n FROM audit_log WHERE entity = 'medical_file_view' AND diff_json->>'source' = 'consent'",
    )
    await send(consentsA(ADULT), { cookie: cookies["nurse-a"] })
    const after = await testDb.admin.query<{ n: string }>(
      "SELECT count(*)::text AS n FROM audit_log WHERE entity = 'medical_file_view' AND diff_json->>'source' = 'consent'",
    )
    expect(Number(after.rows[0]?.n ?? 0)).toBe(
      Number(before.rows[0]?.n ?? 0) + 1,
    )
  })

  it("rolls the consent back when its audit insert fails", async () => {
    const countBefore = await consentCount(ADULT)
    calls = 0
    badCallIndex = 1 // consent id succeeds, audit id is invalid
    const response = await send(consentsA(ADULT), {
      method: "POST",
      cookie: cookies["doctor-a"],
      body: { version: 1, items: [...CANONICAL_ITEMS] },
    })
    badCallIndex = -1
    expect(response.status).toBe(500)
    expect(await consentCount(ADULT)).toBe(countBefore)
  })
})
