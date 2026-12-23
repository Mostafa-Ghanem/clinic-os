import { branches, clinics } from "@clinic-os/db/schema/locations"
import { patients } from "@clinic-os/db/schema/patients"
import { appointments } from "@clinic-os/db/schema/scheduling"
import { services } from "@clinic-os/db/schema/services"
import { memberships, providers } from "@clinic-os/db/schema/staff"
import { createTestDatabase, type TestDatabase } from "@clinic-os/db/test"
import type { Id } from "@clinic-os/shared/base"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { createApp } from "../../app.ts"
import { type AuthConfig, createIdentity, signIn } from "../auth/instance.ts"
import { registerVisitRoutes } from "./routes.ts"

function id(n: number): Id {
  return `018f0f0f-0000-7000-8000-${n.toString(16).padStart(12, "0")}`
}

const CLINIC_A = id(0x8a01)
const CLINIC_B = id(0x8a02)
const BRANCH_A = id(0x8a31)
const SERVICE_A = id(0x8a41)
const PROV_A = id(0x8a21)
const PROV_A2 = id(0x8a22)
const P1 = id(0x8a51)
const P_B = id(0x8a52)
const APPT_RUN = id(0x8a61)
const TRUSTED_ORIGIN = "https://clinic.example.test"
const PASSWORD = "Synthetic-visit-password-123"
const authConfig: AuthConfig = {
  trustedOrigin: TRUSTED_ORIGIN,
  secret: "synthetic-visit-secret-with-32-characters",
}
const ICD_CODE = "Z99.0000"
const visitsA = (patient: Id) =>
  `/v1/clinics/${CLINIC_A}/patients/${patient}/visits`
const EMPTY_VITALS = {
  bpSys: null,
  bpDia: null,
  pulse: null,
  tempC: null,
  spo2: null,
  weightKg: null,
  heightCm: null,
}

let testDb: TestDatabase
let nextCounter = 0x8b00

function freshId(): Id {
  nextCounter += 1
  return id(nextCounter)
}

function toCookieHeader(setCookies: readonly string[]): string {
  return setCookies
    .map((cookie) => cookie.split(";", 1)[0] ?? "")
    .filter((pair) => pair.length > 0)
    .join("; ")
}

describe("visit routes", () => {
  const cookies: Record<string, string> = {}
  const userIds: Record<string, Id> = {}
  let app: ReturnType<typeof createApp>
  let visitId = ""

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

  beforeAll(async () => {
    testDb = await createTestDatabase()
    app = createApp({
      logger: () => {},
      mountFeatures: (instance) =>
        registerVisitRoutes(instance, {
          database: testDb.database,
          config: authConfig,
          clock: () => new Date("2026-01-05T10:00:00.000Z"),
          newId: freshId,
        }),
    })

    const people = [
      ["owner-a", "مالك أ"],
      ["doctor-a", "طبيب أ"],
      ["doctor2-a", "طبيب ٢"],
      ["nurse-a", "ممرضة أ"],
      ["secretary-a", "سكرتيرة أ"],
      ["owner-b", "مالك ب"],
    ] as const
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      for (const [local, name] of people) {
        const identity = await createIdentity(tx, authConfig, {
          name,
          email: `vis-${local}@example.test`,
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
        .values({ id: CLINIC_A, name: "عيادة أ", slug: "visits-a" })
      await tx.orm.insert(memberships).values([
        {
          id: id(0x8a71),
          clinicId: CLINIC_A,
          userId: userIds["owner-a"] ?? "",
          role: "owner",
        },
        {
          id: id(0x8a72),
          clinicId: CLINIC_A,
          userId: userIds["doctor-a"] ?? "",
          role: "doctor",
        },
        {
          id: id(0x8a73),
          clinicId: CLINIC_A,
          userId: userIds["doctor2-a"] ?? "",
          role: "doctor",
        },
        {
          id: id(0x8a74),
          clinicId: CLINIC_A,
          userId: userIds["nurse-a"] ?? "",
          role: "nurse",
        },
        {
          id: id(0x8a75),
          clinicId: CLINIC_A,
          userId: userIds["secretary-a"] ?? "",
          role: "secretary",
        },
      ])
      await tx.orm.insert(providers).values([
        {
          id: PROV_A,
          clinicId: CLINIC_A,
          userId: userIds["doctor-a"] ?? "",
          displayName: "د. أ",
        },
        {
          id: PROV_A2,
          clinicId: CLINIC_A,
          userId: userIds["doctor2-a"] ?? "",
          displayName: "د. أ٢",
        },
      ])
      await tx.orm
        .insert(branches)
        .values({ id: BRANCH_A, clinicId: CLINIC_A, name: "فرع أ" })
      await tx.orm.insert(services).values({
        id: SERVICE_A,
        clinicId: CLINIC_A,
        nameAr: "كشف",
        kind: "consultation",
        durationMin: 30,
        pricePiastres: 10000,
      })
      await tx.orm.insert(patients).values({
        id: P1,
        clinicId: CLINIC_A,
        fullName: "مريض أول",
        fullNameNormalized: "مريض أول",
        sex: "unknown",
      })
      await tx.orm.insert(appointments).values({
        id: APPT_RUN,
        clinicId: CLINIC_A,
        patientId: P1,
        providerId: PROV_A,
        serviceId: SERVICE_A,
        branchId: BRANCH_A,
        startsAt: "2026-01-05T08:00:00.000Z",
        endsAt: "2026-01-05T08:30:00.000Z",
        status: "in_room",
        source: "phone",
        bookingCode: "VISHTTP00001",
      })
    })
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_B)
      await tx.orm
        .insert(clinics)
        .values({ id: CLINIC_B, name: "عيادة ب", slug: "visits-b" })
      await tx.orm.insert(memberships).values({
        id: id(0x8a76),
        clinicId: CLINIC_B,
        userId: userIds["owner-b"] ?? "",
        role: "owner",
      })
      await tx.orm.insert(patients).values({
        id: P_B,
        clinicId: CLINIC_B,
        fullName: "مريض ب",
        fullNameNormalized: "مريض ب",
        sex: "unknown",
      })
    })
    await testDb.admin.query(
      "INSERT INTO public.icd10_codes (code, label_en, label_ar, search_text) VALUES ($1, $2, $3, $4)",
      [ICD_CODE, "Synthetic test code", null, "synthetic test code"],
    )
  })

  afterAll(async () => {
    await testDb.close()
  })

  it("rejects anonymous and secretary reads", async () => {
    expect((await send(visitsA(P1), { cookie: null })).status).toBe(401)
    expect(
      (await send(visitsA(P1), { cookie: cookies["secretary-a"] })).status,
    ).toBe(403)
  })

  it("creates version 1 with Location and no-store, then patches to version 2", async () => {
    const created = await send(visitsA(P1), {
      method: "POST",
      cookie: cookies["owner-a"],
      body: { providerId: PROV_A, appointmentId: APPT_RUN },
    })
    expect(created.status).toBe(201)
    expect(created.headers.get("cache-control")).toBe("no-store")
    const body = (await created.json()) as {
      data: { id: string; version: number }
    }
    expect(body.data.version).toBe(1)
    visitId = body.data.id
    expect(created.headers.get("location")).toBe(`${visitsA(P1)}/${visitId}`)

    const patched = await send(`${visitsA(P1)}/${visitId}`, {
      method: "PATCH",
      cookie: cookies["owner-a"],
      body: {
        expectedVersion: 1,
        complaint: "شكوى تجريبية",
        vitals: { ...EMPTY_VITALS, tempC: "36.5" },
        diagnoses: [
          { icd10Code: ICD_CODE, text: "تشخيص تجريبي", isPrimary: true },
        ],
      },
    })
    expect(patched.status).toBe(200)
    expect(await patched.json()).toMatchObject({
      data: {
        version: 2,
        complaint: "شكوى تجريبية",
        vitals: { tempC: "36.5" },
      },
    })
  })

  it("answers a stale expectedVersion with a 409 that names the version conflict", async () => {
    const stale = await send(`${visitsA(P1)}/${visitId}`, {
      method: "PATCH",
      cookie: cookies["owner-a"],
      body: { expectedVersion: 1, complaint: "شكوى تجريبية" },
    })
    expect(stale.status).toBe(409)
    expect(await stale.json()).toMatchObject({
      error: {
        details: [{ path: "body.expectedVersion", code: "version_conflict" }],
      },
    })
  })

  it("shows nurses vitals only and refuses nurse writes", async () => {
    const list = await send(visitsA(P1), { cookie: cookies["nurse-a"] })
    expect(list.status).toBe(200)
    const listBody = (await list.json()) as {
      data: Array<Record<string, unknown>>
    }
    const row = listBody.data[0] ?? {}
    expect(row).toMatchObject({ view: "vitals", version: 2 })
    expect(Object.keys(row)).not.toContain("complaint")
    expect(Object.keys(row)).not.toContain("exam")
    const single = await send(`${visitsA(P1)}/${visitId}`, {
      cookie: cookies["nurse-a"],
    })
    const singleBody = (await single.json()) as {
      data: Record<string, unknown>
    }
    expect(singleBody.data).toMatchObject({ view: "vitals" })
    expect(Object.keys(singleBody.data)).not.toContain("complaint")
    expect(Object.keys(singleBody.data)).not.toContain("exam")
    expect(
      (
        await send(`${visitsA(P1)}/${visitId}`, {
          method: "PATCH",
          cookie: cookies["nurse-a"],
          body: { expectedVersion: 2, complaint: "x" },
        })
      ).status,
    ).toBe(403)
  })

  it("refuses another doctor's provider and clinic B access", async () => {
    expect(
      (
        await send(`${visitsA(P1)}/${visitId}`, {
          method: "PATCH",
          cookie: cookies["doctor2-a"],
          body: { expectedVersion: 2, complaint: "x" },
        })
      ).status,
    ).toBe(403)
    expect(
      (
        await send(`/v1/clinics/${CLINIC_A}/patients/${P1}/visits`, {
          cookie: cookies["owner-b"],
        })
      ).status,
    ).toBe(403)
    expect(
      (
        await send(
          `/v1/clinics/${CLINIC_B}/patients/${P_B}/visits/${visitId}`,
          { cookie: cookies["owner-b"] },
        )
      ).status,
    ).toBe(404)
  })

  it("rejects a wrong Origin, an unknown body field and a duplicate page query with 400 or 403", async () => {
    expect(
      (
        await send(`${visitsA(P1)}/${visitId}`, {
          method: "PATCH",
          cookie: cookies["owner-a"],
          origin: "https://evil.example.test",
          body: { expectedVersion: 2, complaint: "x" },
        })
      ).status,
    ).toBe(403)
    expect(
      (
        await send(`${visitsA(P1)}/${visitId}`, {
          method: "PATCH",
          cookie: cookies["owner-a"],
          body: { expectedVersion: 2, unknownField: 1 },
        })
      ).status,
    ).toBe(400)
    expect(
      (
        await send(`${visitsA(P1)}?page=1&page=2`, {
          cookie: cookies["owner-a"],
        })
      ).status,
    ).toBe(400)
  })

  it("leaves exactly two clinic audit rows for the visit", async () => {
    const result = await testDb.admin.query<{ n: string }>(
      "SELECT count(*)::text AS n FROM audit_log WHERE entity = 'visit' AND entity_id = $1",
      [visitId],
    )
    expect(Number(result.rows[0]?.n ?? 0)).toBe(2)
  })
})
