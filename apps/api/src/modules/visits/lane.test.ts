import { clinics } from "@clinic-os/db/schema/locations"
import { patients } from "@clinic-os/db/schema/patients"
import { memberships, providers } from "@clinic-os/db/schema/staff"
import { createTestDatabase, type TestDatabase } from "@clinic-os/db/test"
import type { Id } from "@clinic-os/shared/base"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { createApp } from "../../app.ts"
import { type AuthConfig, createIdentity, signIn } from "../auth/instance.ts"

function id(n: number): Id {
  return `018f0f0f-0000-7000-8000-${n.toString(16).padStart(12, "0")}`
}

const CLINIC_A = id(0x9a01)
const CLINIC_B = id(0x9a02)
const PROV_A = id(0x9a21)
const P1 = id(0x9a51)
const DRUG_B = id(0x9a81)
const DRUG_C = id(0x9a82)
const ORIGIN = "https://clinic.example.test"
const PASSWORD = "Synthetic-lane-password-123"
const authConfig: AuthConfig = {
  trustedOrigin: ORIGIN,
  secret: "synthetic-lane-secret-with-32-characters",
}
const email = (local: string) => `${local}@example.test`
const VITALS_PAYLOAD = {
  bpSys: null,
  bpDia: null,
  pulse: null,
  tempC: "36.5",
  spo2: null,
  weightKg: null,
  heightCm: null,
}

function toCookieHeader(setCookies: readonly string[]): string {
  return setCookies
    .map((cookie) => cookie.split(";", 1)[0] ?? "")
    .filter((pair) => pair.length > 0)
    .join("; ")
}

describe("medical lane composition", () => {
  let testDb: TestDatabase
  let app: ReturnType<typeof createApp>
  let doctor: string
  let nurse: string
  let ownerB: string
  let visitId = ""

  function call(
    method: string,
    path: string,
    options: { cookie?: string; body?: unknown } = {},
  ) {
    const headers = new Headers({ origin: ORIGIN })
    if (options.cookie !== undefined) headers.set("cookie", options.cookie)
    if (options.body !== undefined)
      headers.set("content-type", "application/json")
    return app.request(path, {
      method,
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
      auth: { database: testDb.database, config: authConfig },
    })

    const names = ["owner-a", "doctor-a", "nurse-a", "owner-b"]
    const identities = await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      const result = []
      for (const name of names) {
        result.push(
          await createIdentity(tx, authConfig, {
            name: `مستخدم ${name}`,
            email: email(`lane-${name}`),
            password: PASSWORD,
          }),
        )
      }
      return result
    })
    const cookies = await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      const result: string[] = []
      for (const identity of identities) {
        const signed = await signIn(
          tx,
          authConfig,
          { email: identity.email, password: PASSWORD },
          new Headers({ origin: ORIGIN }),
        )
        result.push(toCookieHeader(signed.cookies))
      }
      return result
    })
    ;[, doctor, nurse, ownerB] = cookies as [string, string, string, string]
    const [ownerId, doctorId, nurseId, ownerBId] = identities.map(
      (i) => i.id,
    ) as [string, string, string, string]

    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_A)
      await tx.orm
        .insert(clinics)
        .values([
          { id: CLINIC_A, name: "عيادة تجريبية أ", slug: "lane-demo-a" },
        ])
    })
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_B)
      await tx.orm
        .insert(clinics)
        .values([
          { id: CLINIC_B, name: "عيادة تجريبية ب", slug: "lane-demo-b" },
        ])
    })
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_A)
      await tx.orm.insert(memberships).values([
        { id: id(0x9a31), clinicId: CLINIC_A, userId: ownerId, role: "owner" },
        {
          id: id(0x9a32),
          clinicId: CLINIC_A,
          userId: doctorId,
          role: "doctor",
        },
        { id: id(0x9a33), clinicId: CLINIC_A, userId: nurseId, role: "nurse" },
      ])
      await tx.orm.insert(providers).values({
        id: PROV_A,
        clinicId: CLINIC_A,
        userId: doctorId,
        displayName: "د. أ",
      })
      await tx.orm.insert(patients).values({
        id: P1,
        clinicId: CLINIC_A,
        fullName: "مريض أ",
        fullNameNormalized: "مريض ا",
        sex: "unknown",
        allergyStatus: "none_known",
      })
    })
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_B)
      await tx.orm.insert(memberships).values([
        {
          id: id(0x9a34),
          clinicId: CLINIC_B,
          userId: ownerBId,
          role: "owner",
        },
      ])
    })

    // Synthetic drug catalog with a moderate interaction, for the prescription check.
    for (const [drugId, code] of [
      [DRUG_B, "SYN-B"],
      [DRUG_C, "SYN-C"],
    ] as const) {
      await testDb.admin.query(
        `INSERT INTO drugs (id, trade_name_ar, trade_name_en, form, strength, eda_reg_no, search_text)
         VALUES ($1, $2, $3, 'tablet', '1 unit', $4, $5)`,
        [drugId, `دواء ${code}`, code, `SYN-REG-${code}`, `دواء ${code}`],
      )
      await testDb.admin.query(
        `INSERT INTO drug_ingredients (drug_id, ingredient_code, amount) VALUES ($1, $2, '1')`,
        [drugId, code],
      )
    }
    await testDb.admin.query(
      `INSERT INTO drug_interactions (ingredient_a, ingredient_b, severity, note)
       VALUES ('SYN-B', 'SYN-C', 'moderate', 'synthetic')`,
    )
  })

  afterAll(async () => {
    await testDb.close()
  })

  it("mounts the ICD, drug, health, visit and prescription routes under the default composition", async () => {
    const paths = [
      `/v1/clinics/${CLINIC_A}/icd10?q=a`,
      `/v1/clinics/${CLINIC_A}/drugs?q=a`,
      `/v1/clinics/${CLINIC_A}/patients/${P1}/health`,
      `/v1/clinics/${CLINIC_A}/patients/${P1}/visits`,
      `/v1/clinics/${CLINIC_A}/patients/${P1}/visits/${id(0x9a71)}/prescription`,
    ]
    for (const path of paths) {
      // A mounted route answers 401 to an anonymous caller; an unmounted one answers 404.
      expect((await call("GET", path)).status, path).toBe(401)
    }
  })

  it("lets a doctor create a visit, save vitals at version 2, and refuse a stale version", async () => {
    const created = await call(
      "POST",
      `/v1/clinics/${CLINIC_A}/patients/${P1}/visits`,
      {
        cookie: doctor,
        body: { providerId: PROV_A, appointmentId: null },
      },
    )
    expect(created.status).toBe(201)
    visitId = ((await created.json()) as { data: { id: string } }).data.id
    const visitPath = `/v1/clinics/${CLINIC_A}/patients/${P1}/visits/${visitId}`

    const patched = await call("PATCH", visitPath, {
      cookie: doctor,
      body: { expectedVersion: 1, vitals: VITALS_PAYLOAD },
    })
    expect(patched.status).toBe(200)
    expect(
      ((await patched.json()) as { data: { version: number } }).data.version,
    ).toBe(2)

    const stale = await call("PATCH", visitPath, {
      cookie: doctor,
      body: { expectedVersion: 1, vitals: VITALS_PAYLOAD },
    })
    expect(stale.status).toBe(409)
  })

  it("shows a nurse vitals only, refuses nurse writes and prescriptions, and keeps clinic B out", async () => {
    const list = await call(
      "GET",
      `/v1/clinics/${CLINIC_A}/patients/${P1}/visits`,
      {
        cookie: nurse,
      },
    )
    expect(list.status).toBe(200)
    const page = (await list.json()) as { data: Record<string, unknown>[] }
    for (const row of page.data) {
      expect(Object.keys(row)).not.toContain("complaint")
      expect(Object.keys(row)).not.toContain("diagnoses")
    }

    const nurseWrite = await call(
      "PATCH",
      `/v1/clinics/${CLINIC_A}/patients/${P1}/visits/${visitId}`,
      {
        cookie: nurse,
        body: { expectedVersion: 1, complaint: "ممنوع" },
      },
    )
    expect(nurseWrite.status).toBe(403)

    const nurseRx = await call(
      "GET",
      `/v1/clinics/${CLINIC_A}/patients/${P1}/visits/${visitId}/prescription`,
      { cookie: nurse },
    )
    expect(nurseRx.status).toBe(403)

    const otherClinic = await call(
      "GET",
      `/v1/clinics/${CLINIC_B}/patients/${P1}/visits/${visitId}`,
      { cookie: ownerB },
    )
    expect(otherClinic.status).toBe(404)
  })

  it("saves a prescription with a moderate interaction warning for the doctor's visit", async () => {
    const visits = await call(
      "GET",
      `/v1/clinics/${CLINIC_A}/patients/${P1}/visits`,
      {
        cookie: doctor,
      },
    )
    const page = (await visits.json()) as { data: { id: string }[] }
    expect(page.data[0]?.id).toBe(visitId)

    const saved = await call(
      "PUT",
      `/v1/clinics/${CLINIC_A}/patients/${P1}/visits/${visitId}/prescription`,
      {
        cookie: doctor,
        body: {
          expectedUpdatedAt: null,
          advice: null,
          nextVisitDate: null,
          items: [
            {
              drugId: DRUG_B,
              freeText: null,
              dose: "1 unit",
              frequency: "daily",
              duration: "5 days",
              route: null,
            },
            {
              drugId: DRUG_C,
              freeText: null,
              dose: "1 unit",
              frequency: "daily",
              duration: "5 days",
              route: null,
            },
          ],
        },
      },
    )
    expect(saved.status).toBe(201)
    const dto = (
      (await saved.json()) as {
        data: { checks: { kind: string; severity: string }[] }
      }
    ).data
    expect(dto.checks).toEqual([
      expect.objectContaining({ kind: "interaction", severity: "warn" }),
    ])
  })
})
