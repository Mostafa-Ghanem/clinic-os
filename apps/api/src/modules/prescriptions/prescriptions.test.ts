import { auditLog } from "@clinic-os/db/schema/audit"
import { clinics } from "@clinic-os/db/schema/locations"
import { allergies } from "@clinic-os/db/schema/patient-records"
import { patients } from "@clinic-os/db/schema/patients"
import { memberships, providers } from "@clinic-os/db/schema/staff"
import { visits } from "@clinic-os/db/schema/visits"
import { createTestDatabase, type TestDatabase } from "@clinic-os/db/test"
import { and, eq } from "drizzle-orm"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { createApp } from "../../app.ts"
import { type AuthConfig, createIdentity, signIn } from "../auth/instance.ts"
import { registerPrescriptionRoutes } from "./routes.ts"

type DtoItem = {
  position: number
  drugId: string | null
  drugLabel: { nameEn: string | null } | null
}
type Dto = {
  updatedAt: string
  printedAt: string | null
  items: DtoItem[]
  checks: { kind: string; severity: string; positions: number[] }[]
}
type ErrorBody = {
  error: { code: string; details?: { path: string; code: string }[] }
}

const CLINIC_A = "018f0f0f-0000-7000-8000-00000000f001"
const CLINIC_B = "018f0f0f-0000-7000-8000-00000000f002"
const ORIGIN = "https://clinic.example.test"
const PASSWORD = "Synthetic-rx-password-123"
const authConfig: AuthConfig = {
  trustedOrigin: ORIGIN,
  secret: "synthetic-prescription-secret-with-32-characters",
}
const email = (local: string) => `${local}@example.test`

const ID = (suffix: string) =>
  `018f0f0f-0000-7000-8000-${suffix.padStart(12, "0")}`
const PATIENT_A = ID("f101")
const PATIENT_A2 = ID("f102")
const PROV_A1 = ID("f111")
const PROV_A2 = ID("f112")
const VISIT_1 = ID("f121")
const VISIT_2 = ID("f122")
const VISIT_3 = ID("f123")
const VISIT_4 = ID("f124")
const DRUG_A = ID("f601")
const DRUG_B = ID("f602")
const DRUG_C = ID("f603")

const CASE_BASE = (clinicId: string, patientId: string, visitId: string) =>
  `/v1/clinics/${clinicId}/patients/${patientId}/visits/${visitId}/prescription`

function toCookieHeader(setCookies: readonly string[]): string {
  return setCookies
    .map((cookie) => cookie.split(";", 1)[0] ?? "")
    .filter((pair) => pair.length > 0)
    .join("; ")
}

async function dataOf(response: Response): Promise<Dto> {
  return ((await response.json()) as { data: Dto }).data
}

async function errorOf(response: Response): Promise<ErrorBody["error"]> {
  return ((await response.json()) as ErrorBody).error
}

describe("prescription persistence and safety", () => {
  let testDb: TestDatabase
  let app: ReturnType<typeof createApp>
  let secretary: string
  let doctor: string
  let otherDoctor: string
  let nurse: string
  let ownerB: string

  function call(
    method: string,
    path: string,
    options: { cookie?: string; body?: unknown; origin?: string } = {},
  ) {
    const headers = new Headers({ origin: options.origin ?? ORIGIN })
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

  async function getDto(
    visitId: string,
    cookie = doctor,
    patientId = PATIENT_A,
  ) {
    const response = await call(
      "GET",
      CASE_BASE(CLINIC_A, patientId, visitId),
      { cookie },
    )
    return {
      status: response.status,
      body: (await response.json()) as { data?: Dto },
    }
  }

  beforeAll(async () => {
    testDb = await createTestDatabase()
    app = createApp({
      logger: () => {},
      mountFeatures: (mounted) =>
        registerPrescriptionRoutes(mounted, {
          database: testDb.database,
          config: authConfig,
        }),
    })

    const names = [
      "owner-a",
      "secretary-a",
      "doctor-a",
      "doctor-a2",
      "nurse-a",
      "owner-b",
    ]
    const identities = await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      const result = []
      for (const name of names) {
        result.push(
          await createIdentity(tx, authConfig, {
            name: `مستخدم ${name}`,
            email: email(`rx-${name}`),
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
    const [
      ,
      secretaryCookie,
      doctorCookie,
      otherDoctorCookie,
      nurseCookie,
      ownerBCookie,
    ] = cookies as [string, string, string, string, string, string]
    secretary = secretaryCookie
    doctor = doctorCookie
    otherDoctor = otherDoctorCookie
    nurse = nurseCookie
    ownerB = ownerBCookie

    const [ownerId, secretaryId, doctorId, otherDoctorId, nurseId] =
      identities.map((i) => i.id) as [
        string,
        string,
        string,
        string,
        string,
        string,
      ]

    for (const [clinicId, name, slug] of [
      [CLINIC_A, "عيادة تجريبية أ", "rx-demo-a"],
      [CLINIC_B, "عيادة تجريبية ب", "rx-demo-b"],
    ] as const) {
      await testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", clinicId)
        await tx.orm.insert(clinics).values({ id: clinicId, name, slug })
      })
    }

    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_A)
      await tx.orm.insert(memberships).values([
        { id: ID("f031"), clinicId: CLINIC_A, userId: ownerId, role: "owner" },
        {
          id: ID("f032"),
          clinicId: CLINIC_A,
          userId: doctorId,
          role: "doctor",
        },
        {
          id: ID("f033"),
          clinicId: CLINIC_A,
          userId: otherDoctorId,
          role: "doctor",
        },
        {
          id: ID("f034"),
          clinicId: CLINIC_A,
          userId: secretaryId,
          role: "secretary",
        },
        { id: ID("f035"), clinicId: CLINIC_A, userId: nurseId, role: "nurse" },
      ])
      await tx.orm.insert(providers).values([
        {
          id: PROV_A1,
          clinicId: CLINIC_A,
          userId: doctorId,
          displayName: "د. أ١",
        },
        {
          id: PROV_A2,
          clinicId: CLINIC_A,
          userId: otherDoctorId,
          displayName: "د. أ٢",
        },
      ])
      await tx.orm.insert(patients).values([
        {
          id: PATIENT_A,
          clinicId: CLINIC_A,
          fullName: "مريض أ",
          fullNameNormalized: "مريض ا",
          sex: "unknown",
          allergyStatus: "none_known",
        },
        {
          id: PATIENT_A2,
          clinicId: CLINIC_A,
          fullName: "مريض أ٢",
          fullNameNormalized: "مريض ا٢",
          sex: "unknown",
          allergyStatus: "none_known",
        },
      ])
      await tx.orm.insert(visits).values([
        {
          id: VISIT_1,
          clinicId: CLINIC_A,
          patientId: PATIENT_A,
          providerId: PROV_A1,
        },
        {
          id: VISIT_2,
          clinicId: CLINIC_A,
          patientId: PATIENT_A,
          providerId: PROV_A1,
        },
        {
          id: VISIT_3,
          clinicId: CLINIC_A,
          patientId: PATIENT_A,
          providerId: PROV_A1,
        },
        {
          id: VISIT_4,
          clinicId: CLINIC_A,
          patientId: PATIENT_A,
          providerId: PROV_A1,
        },
      ])
    })

    // Global synthetic catalog. The codes are fake and carry no clinical meaning.
    const drugs: [string, string, string][] = [
      [DRUG_A, "دواء تجريبي أ", "SYN-A"],
      [DRUG_B, "دواء تجريبي ب", "SYN-B"],
      [DRUG_C, "دواء تجريبي ج", "SYN-C"],
    ]
    for (const [id, name, code] of drugs) {
      await testDb.admin.query(
        `INSERT INTO drugs (id, trade_name_ar, trade_name_en, form, strength, eda_reg_no, search_text)
         VALUES ($1, $2, $3, 'tablet', '1 unit', $4, $5)`,
        [id, name, code, `SYN-REG-${code}`, name],
      )
      await testDb.admin.query(
        `INSERT INTO drug_ingredients (drug_id, ingredient_code, amount) VALUES ($1, $2, '1')`,
        [id, code],
      )
    }
    await testDb.admin.query(
      `INSERT INTO drug_interactions (ingredient_a, ingredient_b, severity, note) VALUES
       ('SYN-A', 'SYN-B', 'severe', 'synthetic'),
       ('SYN-B', 'SYN-C', 'moderate', 'synthetic')`,
    )
  })

  afterAll(async () => {
    await testDb.close()
  })

  const item = (drugId: string | null, dose = "1 unit") => ({
    drugId,
    freeText: drugId === null ? "شراب تجريبي" : null,
    dose: drugId === null ? "5 ml" : dose,
    frequency: "daily",
    duration: drugId === null ? "3 days" : "5 days",
    route: null,
  })

  it("requires a session and keeps secretary and nurse out of reads", async () => {
    const anonymous = await call("GET", CASE_BASE(CLINIC_A, PATIENT_A, VISIT_1))
    expect(anonymous.status).toBe(401)
    expect((await getDto(VISIT_1, secretary)).status).toBe(403)
    expect((await getDto(VISIT_1, nurse)).status).toBe(403)
  })

  it("creates a prescription with 201, Location and an unverified warning", async () => {
    const response = await call(
      "PUT",
      CASE_BASE(CLINIC_A, PATIENT_A, VISIT_1),
      {
        cookie: doctor,
        body: {
          expectedUpdatedAt: null,
          advice: null,
          nextVisitDate: null,
          items: [item(DRUG_C), item(null)],
        },
      },
    )
    expect(response.status).toBe(201)
    expect(response.headers.get("location")).toContain(
      `/visits/${VISIT_1}/prescription`,
    )
    const created = await dataOf(response)
    expect(created.items.map((i) => i.position)).toEqual([1, 2])
    expect(created.items[0]?.drugLabel?.nameEn).toBe("SYN-C")
    expect(created.checks).toEqual([
      { kind: "unverified", severity: "warn", positions: [2] },
    ])

    const read = await getDto(VISIT_1)
    expect(read.status).toBe(200)
    expect(read.body.data?.items.map((i) => i.drugId)).toEqual([DRUG_C, null])
  })

  it("answers stale stamps with 409 and an unchanged save with the current DTO", async () => {
    const current = (await getDto(VISIT_1)).body.data as Dto
    const stale = await call("PUT", CASE_BASE(CLINIC_A, PATIENT_A, VISIT_1), {
      cookie: doctor,
      body: {
        expectedUpdatedAt: null,
        advice: null,
        nextVisitDate: null,
        items: [item(DRUG_C)],
      },
    })
    expect(stale.status).toBe(409)

    const unchanged = await call(
      "PUT",
      CASE_BASE(CLINIC_A, PATIENT_A, VISIT_1),
      {
        cookie: doctor,
        body: {
          expectedUpdatedAt: current.updatedAt,
          advice: null,
          nextVisitDate: null,
          items: [item(DRUG_C), item(null)],
        },
      },
    )
    expect(unchanged.status).toBe(200)
    expect((await dataOf(unchanged)).updatedAt).toBe(current.updatedAt)

    const replaced = await call(
      "PUT",
      CASE_BASE(CLINIC_A, PATIENT_A, VISIT_1),
      {
        cookie: doctor,
        body: {
          expectedUpdatedAt: current.updatedAt,
          advice: "اشرب الماء",
          nextVisitDate: null,
          items: [item(DRUG_B)],
        },
      },
    )
    expect(replaced.status).toBe(200)
    const after = await dataOf(replaced)
    expect(after.updatedAt > current.updatedAt).toBe(true)
    expect(after.items.map((i) => i.position)).toEqual([1])
    expect(after.items[0]?.drugId).toBe(DRUG_B)
  })

  it("blocks a severe interaction at create, with no header written", async () => {
    const response = await call(
      "PUT",
      CASE_BASE(CLINIC_A, PATIENT_A, VISIT_2),
      {
        cookie: doctor,
        body: {
          expectedUpdatedAt: null,
          advice: null,
          nextVisitDate: null,
          items: [item(DRUG_A), item(DRUG_B)],
        },
      },
    )
    expect(response.status).toBe(400)
    const error = await errorOf(response)
    expect(error.details).toEqual(
      expect.arrayContaining([
        { path: "body.items.0", code: "interaction" },
        { path: "body.items.1", code: "interaction" },
      ]),
    )
    expect((await getDto(VISIT_2)).status).toBe(404)
  })

  it("warns and persists a moderate interaction", async () => {
    const response = await call(
      "PUT",
      CASE_BASE(CLINIC_A, PATIENT_A, VISIT_3),
      {
        cookie: doctor,
        body: {
          expectedUpdatedAt: null,
          advice: null,
          nextVisitDate: null,
          items: [item(DRUG_B), item(DRUG_C)],
        },
      },
    )
    expect(response.status).toBe(201)
    const dto = await dataOf(response)
    expect(dto.checks).toEqual([
      { kind: "interaction", severity: "warn", positions: [1, 2] },
    ])
  })

  it("records an allergy, then refuses to print a saved item that now conflicts", async () => {
    // Saved before the allergy existed, so the save itself was allowed.
    const saved = await call("PUT", CASE_BASE(CLINIC_A, PATIENT_A, VISIT_4), {
      cookie: doctor,
      body: {
        expectedUpdatedAt: null,
        advice: null,
        nextVisitDate: null,
        items: [item(DRUG_A)],
      },
    })
    expect(saved.status).toBe(201)
    const savedDto = await dataOf(saved)

    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_A)
      await tx.orm.insert(allergies).values({
        id: ID("f701"),
        clinicId: CLINIC_A,
        patientId: PATIENT_A,
        substanceCode: "SYN-A",
        substanceText: "مادة تجريبية",
        severity: "severe",
      })
    })

    const print = await call(
      "POST",
      `${CASE_BASE(CLINIC_A, PATIENT_A, VISIT_4)}/print`,
      {
        cookie: doctor,
        body: { paper: "a5", expectedUpdatedAt: savedDto.updatedAt },
      },
    )
    expect(print.status).toBe(400)
    expect((await errorOf(print)).details).toEqual([
      { path: "body.items.0", code: "allergy" },
    ])
    expect((await getDto(VISIT_4)).body.data?.printedAt).toBeNull()

    const blockedSave = await call(
      "PUT",
      CASE_BASE(CLINIC_A, PATIENT_A, VISIT_2),
      {
        cookie: doctor,
        body: {
          expectedUpdatedAt: null,
          advice: null,
          nextVisitDate: null,
          items: [item(DRUG_A)],
        },
      },
    )
    expect(blockedSave.status).toBe(400)
  })

  it("prints an unaffected prescription once, with a stale print refused", async () => {
    const current = (await getDto(VISIT_1)).body.data as Dto
    const stale = await call(
      "POST",
      `${CASE_BASE(CLINIC_A, PATIENT_A, VISIT_1)}/print`,
      {
        cookie: doctor,
        body: { paper: "a4", expectedUpdatedAt: null },
      },
    )
    expect(stale.status).toBe(409)

    const printed = await call(
      "POST",
      `${CASE_BASE(CLINIC_A, PATIENT_A, VISIT_1)}/print`,
      {
        cookie: doctor,
        body: { paper: "a4", expectedUpdatedAt: current.updatedAt },
      },
    )
    expect(printed.status).toBe(200)
    const dto = await dataOf(printed)
    expect(dto.printedAt).not.toBeNull()
    expect(dto.updatedAt > current.updatedAt).toBe(true)

    const invalidPaper = await call(
      "POST",
      `${CASE_BASE(CLINIC_A, PATIENT_A, VISIT_1)}/print`,
      {
        cookie: doctor,
        body: { paper: "a3", expectedUpdatedAt: dto.updatedAt },
      },
    )
    expect(invalidPaper.status).toBe(400)
  })

  it("keeps other doctors to reads, and refuses wrong patients, foreign owners and bad origins", async () => {
    const otherWrite = await call(
      "PUT",
      CASE_BASE(CLINIC_A, PATIENT_A, VISIT_1),
      {
        cookie: otherDoctor,
        body: {
          expectedUpdatedAt: null,
          advice: null,
          nextVisitDate: null,
          items: [item(DRUG_B)],
        },
      },
    )
    expect(otherWrite.status).toBe(403)
    expect((await getDto(VISIT_1, otherDoctor)).status).toBe(200)

    expect((await getDto(VISIT_1, doctor, PATIENT_A2)).status).toBe(404)
    expect((await getDto(VISIT_1, ownerB)).status).toBe(403)

    const badOrigin = await call(
      "PUT",
      CASE_BASE(CLINIC_A, PATIENT_A, VISIT_1),
      {
        cookie: doctor,
        origin: "https://evil.example.test",
        body: {
          expectedUpdatedAt: null,
          advice: null,
          nextVisitDate: null,
          items: [item(DRUG_B)],
        },
      },
    )
    expect(badOrigin.status).toBe(403)
  })

  it("writes audit rows with field names and counts only, never clinical content", async () => {
    const rows = await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_A)
      return tx.orm
        .select({ diff: auditLog.diffJson })
        .from(auditLog)
        .where(and(eq(auditLog.entity, "prescription")))
    })
    expect(rows.length).toBeGreaterThan(0)
    const serialized = JSON.stringify(rows)
    for (const forbidden of ["SYN", "دواء", "شراب", "اشرب"]) {
      expect(serialized).not.toContain(forbidden)
    }
    for (const row of rows) {
      const keys = Object.keys(row.diff as Record<string, unknown>)
      for (const key of keys) {
        expect(["fields", "itemCount"]).toContain(key)
      }
    }
  })
})
