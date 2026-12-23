import { clinics } from "@clinic-os/db/schema/locations"
import { patients } from "@clinic-os/db/schema/patients"
import { memberships } from "@clinic-os/db/schema/staff"
import { createTestDatabase, type TestDatabase } from "@clinic-os/db/test"
import type { Id } from "@clinic-os/shared/base"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { createApp } from "../../app.ts"
import { type AuthConfig, createIdentity, signIn } from "../auth/instance.ts"
import { registerPatientRoutes } from "../patients/routes.ts"
import { registerPatientHealthRoutes } from "./routes.ts"

function id(n: number): Id {
  return `018f0f0f-0000-7000-8000-${n.toString(16).padStart(12, "0")}`
}

const CLINIC_A = id(0xa001)
const CLINIC_B = id(0xa002)
const P1 = id(0xa501)
const P2 = id(0xa502)
const P_CAP = id(0xa503)
const FOREIGN_B = id(0xa601)
const TRUSTED_ORIGIN = "https://clinic.example.test"
const PASSWORD = "Synthetic-health-password-123"
const authConfig: AuthConfig = {
  trustedOrigin: TRUSTED_ORIGIN,
  secret: "synthetic-health-secret-with-32-characters",
}
const ICD_CODE = "Z99.0000"
const healthA = (patient: Id) =>
  `/v1/clinics/${CLINIC_A}/patients/${patient}/health`
const allergiesA = (patient: Id) =>
  `/v1/clinics/${CLINIC_A}/patients/${patient}/allergies`
const statusA = (patient: Id) =>
  `/v1/clinics/${CLINIC_A}/patients/${patient}/allergy-status`
const conditionsA = (patient: Id) =>
  `/v1/clinics/${CLINIC_A}/patients/${patient}/conditions`

let testDb: TestDatabase
const clockInstant = "2026-12-22T22:00:00.000Z" // Cairo 2026-12-23
let nextCounter = 0xb000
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

describe("patient allergies and conditions", () => {
  const cookies: Record<string, string> = {}
  const userIds: Record<string, Id> = {}
  let app: ReturnType<typeof createApp>
  let allergyOfP1 = ""
  let allergyOfP2 = ""
  let conditionId = ""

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

  async function count(sql: string, params: unknown[] = []): Promise<number> {
    const result = await testDb.admin.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM (${sql}) AS q`,
      params,
    )
    return Number(result.rows[0]?.n ?? 0)
  }

  async function statusOf(patient: Id): Promise<string> {
    const result = await testDb.admin.query<{ allergy_status: string }>(
      "SELECT allergy_status FROM patients WHERE id = $1",
      [patient],
    )
    return result.rows[0]?.allergy_status ?? ""
  }

  beforeAll(async () => {
    testDb = await createTestDatabase()
    const deps = {
      database: testDb.database,
      config: authConfig,
      clock: () => new Date(clockInstant),
      newId: freshId,
    }
    app = createApp({
      logger: () => {},
      mountFeatures: (instance) => {
        registerPatientRoutes(instance, deps)
        registerPatientHealthRoutes(instance, deps)
      },
    })

    const people = [
      ["owner-a", "مالك أ"],
      ["doctor-a", "طبيب أ"],
      ["nurse-a", "ممرضة أ"],
      ["secretary-a", "سكرتيرة أ"],
      ["accountant-a", "محاسب أ"],
      ["manager-a", "مدير فرع أ"],
      ["owner-b", "مالك ب"],
    ] as const
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      for (const [local, name] of people) {
        const identity = await createIdentity(tx, authConfig, {
          name,
          email: `hl-${local}@example.test`,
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
        .values({ id: CLINIC_A, name: "عيادة أ", slug: "health-a" })
      await tx.orm.insert(memberships).values([
        {
          id: id(0xa701),
          clinicId: CLINIC_A,
          userId: userIds["owner-a"] ?? "",
          role: "owner",
        },
        {
          id: id(0xa702),
          clinicId: CLINIC_A,
          userId: userIds["doctor-a"] ?? "",
          role: "doctor",
        },
        {
          id: id(0xa703),
          clinicId: CLINIC_A,
          userId: userIds["nurse-a"] ?? "",
          role: "nurse",
        },
        {
          id: id(0xa704),
          clinicId: CLINIC_A,
          userId: userIds["secretary-a"] ?? "",
          role: "secretary",
        },
        {
          id: id(0xa705),
          clinicId: CLINIC_A,
          userId: userIds["accountant-a"] ?? "",
          role: "accountant",
        },
        {
          id: id(0xa706),
          clinicId: CLINIC_A,
          userId: userIds["manager-a"] ?? "",
          role: "branch_manager",
        },
      ])
      await tx.orm.insert(patients).values([
        {
          id: P1,
          clinicId: CLINIC_A,
          fullName: "مريض أول",
          fullNameNormalized: "مريض أول",
          sex: "unknown",
        },
        {
          id: P2,
          clinicId: CLINIC_A,
          fullName: "مريض ثان",
          fullNameNormalized: "مريض ثان",
          sex: "unknown",
        },
        {
          id: P_CAP,
          clinicId: CLINIC_A,
          fullName: "مريض سقف",
          fullNameNormalized: "مريض سقف",
          sex: "unknown",
        },
      ])
    })
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_B)
      await tx.orm
        .insert(clinics)
        .values({ id: CLINIC_B, name: "عيادة ب", slug: "health-b" })
      await tx.orm.insert(memberships).values({
        id: id(0xa707),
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
    await testDb.admin.query(
      "INSERT INTO public.icd10_codes (code, label_en, label_ar, search_text) VALUES ($1, $2, $3, $4)",
      [ICD_CODE, "Synthetic test code", null, "synthetic test code"],
    )
  })

  afterAll(async () => {
    await testDb.close()
  })

  it("starts a new patient as unknown with empty lists and records the read", async () => {
    const before = await count(
      "SELECT id FROM audit_log WHERE entity = 'medical_file_view' AND diff_json->>'source' = 'health'",
    )
    const response = await send(healthA(P1), { cookie: cookies["doctor-a"] })
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(await response.json()).toEqual({
      data: { allergyStatus: "unknown", allergies: [], conditions: [] },
    })
    const after = await count(
      "SELECT id FROM audit_log WHERE entity = 'medical_file_view' AND diff_json->>'source' = 'health'",
    )
    expect(after).toBe(before + 1)
  })

  it("sets none_known and treats a repeat as a no-op without audit", async () => {
    const before = await count(
      "SELECT id FROM audit_log WHERE entity = 'patient' AND entity_id = $1",
      [P1],
    )
    const first = await send(statusA(P1), {
      method: "PUT",
      cookie: cookies["doctor-a"],
      body: { status: "none_known" },
    })
    expect(first.status).toBe(200)
    expect(await first.json()).toMatchObject({
      data: { allergyStatus: "none_known" },
    })
    const second = await send(statusA(P1), {
      method: "PUT",
      cookie: cookies["doctor-a"],
      body: { status: "none_known" },
    })
    expect(second.status).toBe(200)
    const after = await count(
      "SELECT id FROM audit_log WHERE entity = 'patient' AND entity_id = $1",
      [P1],
    )
    expect(after).toBe(before + 1)
  })

  it("records a synthetic allergy as recorded with no clinical text in audit", async () => {
    const created = await send(allergiesA(P1), {
      method: "POST",
      cookie: cookies["doctor-a"],
      body: {
        substanceText: "حساسية تجريبية",
        reaction: "تفاعل تجريبي",
        severity: "mild",
      },
    })
    expect(created.status).toBe(201)
    expect(created.headers.get("location")).toBe(
      `/v1/clinics/${CLINIC_A}/patients/${P1}/health`,
    )
    const body = (await created.json()) as { data: { id: string } }
    allergyOfP1 = body.data.id
    expect(await statusOf(P1)).toBe("recorded")

    const list = await send(healthA(P1), { cookie: cookies["nurse-a"] })
    const listBody = (await list.json()) as {
      data: { allergyStatus: string; allergies: Array<{ id: string }> }
    }
    expect(listBody.data.allergyStatus).toBe("recorded")
    expect(listBody.data.allergies.map((row) => row.id)).toEqual([allergyOfP1])

    const leaked = await count(
      "SELECT id FROM audit_log WHERE diff_json::text LIKE '%حساسية%' OR diff_json::text LIKE '%تفاعل%'",
    )
    expect(leaked).toBe(0)
  })

  it("rejects none_known and unknown while an active allergy exists", async () => {
    for (const status of ["none_known", "unknown"]) {
      const response = await send(statusA(P1), {
        method: "PUT",
        cookie: cookies["doctor-a"],
        body: { status },
      })
      expect(response.status).toBe(409)
    }
    expect(await statusOf(P1)).toBe("recorded")
  })

  it("moves back to unknown, never none_known, when the last allergy is deleted", async () => {
    const deleted = await send(`${allergiesA(P1)}/${allergyOfP1}`, {
      method: "DELETE",
      cookie: cookies["doctor-a"],
    })
    expect(deleted.status).toBe(204)
    expect(await statusOf(P1)).toBe("unknown")
    const again = await send(`${allergiesA(P1)}/${allergyOfP1}`, {
      method: "DELETE",
      cookie: cookies["doctor-a"],
    })
    expect(again.status).toBe(404)
  })

  it("resolves a condition once and adds one audit row per change", async () => {
    const created = await send(conditionsA(P1), {
      method: "POST",
      cookie: cookies["doctor-a"],
      body: {
        text: "حالة تجريبية",
        icd10Code: ICD_CODE,
        onsetDate: "2026-01-01",
        status: "active",
      },
    })
    expect(created.status).toBe(201)
    const body = (await created.json()) as { data: { id: string } }
    conditionId = body.data.id
    const rows = () =>
      count(
        "SELECT id FROM audit_log WHERE entity = 'condition' AND entity_id = $1",
        [conditionId],
      )
    expect(await rows()).toBe(1)

    const patch = (status: string) =>
      send(`${conditionsA(P1)}/${conditionId}`, {
        method: "PATCH",
        cookie: cookies["doctor-a"],
        body: { status },
      })
    expect((await patch("resolved")).status).toBe(200)
    expect(await rows()).toBe(2)
    expect((await patch("resolved")).status).toBe(200)
    expect(await rows()).toBe(2)
  })

  it("accepts a null or omitted ICD code as free text and stores null", async () => {
    for (const body of [
      { text: "حالة نصية", icd10Code: null },
      { text: "حالة نصية" },
    ]) {
      const response = await send(conditionsA(P1), {
        method: "POST",
        cookie: cookies["doctor-a"],
        body,
      })
      expect(response.status).toBe(201)
      expect(await response.json()).toMatchObject({
        data: { text: "حالة نصية", icd10Code: null },
      })
    }
  })

  it("rejects a code outside the catalog and a future onset date with 400", async () => {
    const unknown = await send(conditionsA(P1), {
      method: "POST",
      cookie: cookies["doctor-a"],
      body: { text: "حالة تجريبية", icd10Code: "Q99.9" },
    })
    expect(unknown.status).toBe(400)
    const future = await send(conditionsA(P1), {
      method: "POST",
      cookie: cookies["doctor-a"],
      body: {
        text: "حالة تجريبية",
        icd10Code: ICD_CODE,
        onsetDate: "2026-12-24",
      },
    })
    expect(future.status).toBe(400)
    expect(await future.json()).toMatchObject({
      error: { details: [{ path: "body.onsetDate", code: "future" }] },
    })
  })

  it("lets owners and doctors write, lets nurses read only, and blocks other roles from reading", async () => {
    const owner = await send(allergiesA(P1), {
      method: "POST",
      cookie: cookies["owner-a"],
      body: { substanceText: "حساسية تجريبية" },
    })
    expect(owner.status).toBe(201)
    const ownerBody = (await owner.json()) as { data: { id: string } }
    expect(
      (
        await send(`${allergiesA(P1)}/${ownerBody.data.id}`, {
          method: "DELETE",
          cookie: cookies["owner-a"],
        })
      ).status,
    ).toBe(204)

    expect(
      (await send(healthA(P1), { cookie: cookies["nurse-a"] })).status,
    ).toBe(200)
    expect(
      (
        await send(allergiesA(P1), {
          method: "POST",
          cookie: cookies["nurse-a"],
          body: { substanceText: "حساسية تجريبية" },
        })
      ).status,
    ).toBe(403)
    expect(
      (
        await send(conditionsA(P1), {
          method: "POST",
          cookie: cookies["nurse-a"],
          body: { text: "حالة تجريبية", icd10Code: ICD_CODE },
        })
      ).status,
    ).toBe(403)
    for (const local of ["secretary-a", "accountant-a", "manager-a"]) {
      expect((await send(healthA(P1), { cookie: cookies[local] })).status).toBe(
        403,
      )
    }
  })

  it("returns 404 across clinics and for another patient's allergy", async () => {
    // owner-b is not a member of clinic A at all: membership fails first.
    expect(
      (await send(healthA(P1), { cookie: cookies["owner-b"] })).status,
    ).toBe(403)
    expect(
      (
        await send(`/v1/clinics/${CLINIC_B}/patients/${P1}/health`, {
          cookie: cookies["owner-b"],
        })
      ).status,
    ).toBe(404)
    const other = await send(allergiesA(P2), {
      method: "POST",
      cookie: cookies["doctor-a"],
      body: { substanceText: "حساسية تجريبية" },
    })
    const otherBody = (await other.json()) as { data: { id: string } }
    allergyOfP2 = otherBody.data.id
    expect(
      (
        await send(`${allergiesA(P1)}/${allergyOfP2}`, {
          method: "DELETE",
          cookie: cookies["doctor-a"],
        })
      ).status,
    ).toBe(404)
    expect(
      (
        await send(`${conditionsA(P1)}/${conditionId}`, {
          method: "PATCH",
          cookie: cookies["doctor-a"],
          body: { status: "active" },
        })
      ).status,
    ).toBe(200)
    expect(
      (
        await send(`${conditionsA(P2)}/${conditionId}`, {
          method: "PATCH",
          cookie: cookies["doctor-a"],
          body: { status: "active" },
        })
      ).status,
    ).toBe(404)
  })

  it("rejects a wrong Origin on writes before anything changes", async () => {
    const before = await count(
      "SELECT id FROM allergies WHERE patient_id = $1",
      [P2],
    )
    const response = await send(allergiesA(P2), {
      method: "POST",
      cookie: cookies["doctor-a"],
      origin: "https://evil.example.test",
      body: { substanceText: "حساسية تجريبية" },
    })
    expect(response.status).toBe(403)
    expect(
      await count("SELECT id FROM allergies WHERE patient_id = $1", [P2]),
    ).toBe(before)
  })

  it("leaves the list and status unchanged when the audit insert fails", async () => {
    const status = await statusOf(P1)
    const allergiesBefore = await count(
      "SELECT id FROM allergies WHERE patient_id = $1 AND deleted_at IS NULL",
      [P1],
    )
    calls = 0
    badCallIndex = 1 // allergy id succeeds, its audit id is invalid
    const response = await send(allergiesA(P1), {
      method: "POST",
      cookie: cookies["doctor-a"],
      body: { substanceText: "حساسية تجريبية" },
    })
    badCallIndex = -1
    expect(response.status).toBe(500)
    expect(await statusOf(P1)).toBe(status)
    expect(
      await count(
        "SELECT id FROM allergies WHERE patient_id = $1 AND deleted_at IS NULL",
        [P1],
      ),
    ).toBe(allergiesBefore)
  })

  it("keeps the patient demographics response free of allergy fields", async () => {
    const response = await send(`/v1/clinics/${CLINIC_A}/patients/${P1}`, {
      cookie: cookies["doctor-a"],
    })
    expect(response.status).toBe(200)
    const text = JSON.stringify(await response.json())
    expect(text).not.toContain("allergyStatus")
    expect(text).not.toContain("allergies")
  })

  it("returns 409 once a type already has 100 active rows", async () => {
    await testDb.admin.query(
      `INSERT INTO allergies (id, clinic_id, patient_id, substance_text, severity)
       SELECT gen_random_uuid(), $1, $2, 'حساسية تجريبية', 'unknown' FROM generate_series(1, 100)`,
      [CLINIC_A, P_CAP],
    )
    const allergy = await send(allergiesA(P_CAP), {
      method: "POST",
      cookie: cookies["doctor-a"],
      body: { substanceText: "حساسية تجريبية" },
    })
    expect(allergy.status).toBe(409)
    await testDb.admin.query(
      `INSERT INTO conditions (id, clinic_id, patient_id, text, icd10_code, status)
       SELECT gen_random_uuid(), $1, $2, 'حالة تجريبية', $3, 'active' FROM generate_series(1, 100)`,
      [CLINIC_A, P_CAP, ICD_CODE],
    )
    const condition = await send(conditionsA(P_CAP), {
      method: "POST",
      cookie: cookies["doctor-a"],
      body: { text: "حالة تجريبية", icd10Code: ICD_CODE },
    })
    expect(condition.status).toBe(409)
  })
})
