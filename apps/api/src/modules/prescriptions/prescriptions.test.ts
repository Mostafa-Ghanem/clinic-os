import { auditLog } from "@clinic-os/db/schema/audit"
import { clinics } from "@clinic-os/db/schema/locations"
import { allergies } from "@clinic-os/db/schema/patient-records"
import { patients } from "@clinic-os/db/schema/patients"
import { memberships, providers } from "@clinic-os/db/schema/staff"
import { visits } from "@clinic-os/db/schema/visits"
import { createTestDatabase, type TestDatabase } from "@clinic-os/db/test"
import { and, eq, sql } from "drizzle-orm"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { createApp } from "../../app.ts"
import { type TenantContext, withTenant } from "../../lib/tenancy.ts"
import { type AuthConfig, createIdentity, signIn } from "../auth/instance.ts"
import { registerPrescriptionRoutes } from "./routes.ts"
import { getPrescription, putPrescription } from "./service.ts"

const isPostgresMode =
  process.env.CLINIC_DB_MODE?.trim() === "postgres" ||
  Boolean(process.env.CLINIC_TEST_ADMIN_URL?.trim())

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
type PutResult = Awaited<ReturnType<typeof putPrescription>>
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
const VISIT_5 = ID("f125")
const VISIT_6 = ID("f126")
const VISIT_7 = ID("f127")
const VISIT_8 = ID("f128")
const VISIT_9 = ID("f129")
const VISIT_10 = ID("f12a")
const VISIT_11 = ID("f12b")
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
  let doctorUserId: string
  let seq = 0
  const raceDeps = {
    clock: () => new Date("2026-01-08T06:00:00.000Z"),
    newId: () => {
      seq += 1
      return ID(`f9${String(seq).padStart(4, "0")}`)
    },
  }

  // Runs two tenant transactions on separate connections, released together.
  async function runSimultaneously<T>(
    first: (scope: TenantContext) => Promise<T>,
    second: (scope: TenantContext) => Promise<T>,
  ): Promise<PromiseSettledResult<T>[]> {
    let arrived = 0
    let release = () => {}
    const barrier = new Promise<void>((resolve) => {
      release = resolve
    })
    const pids: number[] = []
    const exec = (fn: (scope: TenantContext) => Promise<T>) =>
      withTenant(testDb.database, CLINIC_A, doctorUserId, async (scope) => {
        await scope.orm.execute(sql`SET LOCAL lock_timeout = '5s'`)
        const [pidRow] = await scope.orm.execute(
          sql`SELECT pg_backend_pid() AS pid`,
        )
        pids.push(Number((pidRow as { pid?: number | string }).pid))
        arrived += 1
        if (arrived === 2) release()
        await barrier
        return fn(scope)
      })
    const results = await Promise.allSettled([exec(first), exec(second)])
    expect(new Set(pids).size).toBe(2)
    return results
  }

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
    doctorUserId = doctorId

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
        {
          id: VISIT_5,
          clinicId: CLINIC_A,
          patientId: PATIENT_A,
          providerId: PROV_A1,
        },
        {
          id: VISIT_6,
          clinicId: CLINIC_A,
          patientId: PATIENT_A,
          providerId: PROV_A1,
        },
        {
          id: VISIT_7,
          clinicId: CLINIC_A,
          patientId: PATIENT_A,
          providerId: PROV_A1,
        },
        {
          id: VISIT_8,
          clinicId: CLINIC_A,
          patientId: PATIENT_A,
          providerId: PROV_A1,
        },
        {
          id: VISIT_9,
          clinicId: CLINIC_A,
          patientId: PATIENT_A2,
          providerId: PROV_A1,
        },
        {
          id: VISIT_10,
          clinicId: CLINIC_A,
          patientId: PATIENT_A2,
          providerId: PROV_A1,
        },
        {
          id: VISIT_11,
          clinicId: CLINIC_A,
          patientId: PATIENT_A2,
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

  it("rolls back header, items and stamp when the audit insert fails, with a generic 500", async () => {
    const seeded = await call("PUT", CASE_BASE(CLINIC_A, PATIENT_A, VISIT_7), {
      cookie: doctor,
      body: {
        expectedUpdatedAt: null,
        advice: "قبل",
        nextVisitDate: null,
        items: [item(DRUG_C)],
      },
    })
    expect(seeded.status).toBe(201)
    const before = (await getDto(VISIT_7)).body.data

    // A synthetic trigger makes only prescription audit rows fail.
    await testDb.admin.query(
      `CREATE OR REPLACE FUNCTION public.rx_test_fail_audit() RETURNS trigger
       LANGUAGE plpgsql AS $$
       BEGIN
         IF NEW.entity = 'prescription' THEN
           RAISE EXCEPTION 'synthetic audit failure';
         END IF;
         RETURN NEW;
       END $$`,
    )
    await testDb.admin.query(
      `CREATE TRIGGER rx_test_fail_audit BEFORE INSERT ON public.audit_log
       FOR EACH ROW EXECUTE FUNCTION public.rx_test_fail_audit()`,
    )
    try {
      const failedReplace = await call(
        "PUT",
        CASE_BASE(CLINIC_A, PATIENT_A, VISIT_7),
        {
          cookie: doctor,
          body: {
            expectedUpdatedAt: before?.updatedAt ?? null,
            advice: "بعد",
            nextVisitDate: null,
            items: [item(DRUG_B)],
          },
        },
      )
      expect(failedReplace.status).toBe(500)
      const replaceBody = (await failedReplace.json()) as {
        error: { code: string }
      }
      expect(replaceBody.error.code).toBe("INTERNAL_ERROR")
      expect(JSON.stringify(replaceBody)).not.toContain("synthetic")

      const failedCreate = await call(
        "PUT",
        CASE_BASE(CLINIC_A, PATIENT_A, VISIT_8),
        {
          cookie: doctor,
          body: {
            expectedUpdatedAt: null,
            advice: null,
            nextVisitDate: null,
            items: [item(DRUG_B)],
          },
        },
      )
      expect(failedCreate.status).toBe(500)
    } finally {
      await testDb.admin.query(
        "DROP TRIGGER IF EXISTS rx_test_fail_audit ON public.audit_log",
      )
      await testDb.admin.query(
        "DROP FUNCTION IF EXISTS public.rx_test_fail_audit()",
      )
    }

    expect((await getDto(VISIT_7)).body.data).toEqual(before)
    expect((await getDto(VISIT_8)).status).toBe(404)
  })

  // Seeds a visit through the HTTP route; a non-201 answer fails with its body.
  async function seedVisit(
    visitId: string,
    patientId: string,
    drugId: string,
  ): Promise<Dto> {
    const seeded = await call("PUT", CASE_BASE(CLINIC_A, patientId, visitId), {
      cookie: doctor,
      body: {
        expectedUpdatedAt: null,
        advice: null,
        nextVisitDate: null,
        items: [item(drugId)],
      },
    })
    if (seeded.status !== 201) {
      throw new Error(
        `seed for ${visitId} answered ${seeded.status}: ${await seeded.text()}`,
      )
    }
    return dataOf(seeded)
  }

  // PATIENT_A2 never gets an allergy, so race fixtures on it are not blocked by safety checks.
  it("saves the race fixture item on a patient without allergies", async () => {
    const dto = await seedVisit(VISIT_9, PATIENT_A2, DRUG_A)
    expect(dto.items.map((i) => i.drugId)).toEqual([DRUG_A])
  })

  it.skipIf(!isPostgresMode)(
    "lets exactly one of two same-stamp saves win and never mixes their items (postgres CI only)",
    async () => {
      const stamp = (await seedVisit(VISIT_10, PATIENT_A2, DRUG_A)).updatedAt

      const results = await runSimultaneously(
        (scope) =>
          putPrescription(scope, raceDeps, PATIENT_A2, VISIT_10, {
            expectedUpdatedAt: stamp,
            advice: "أ",
            nextVisitDate: null,
            items: [item(DRUG_C)],
          }),
        (scope) =>
          putPrescription(scope, raceDeps, PATIENT_A2, VISIT_10, {
            expectedUpdatedAt: stamp,
            advice: "ب",
            nextVisitDate: null,
            items: [item(DRUG_B)],
          }),
      )
      const won = results.filter(
        (r): r is PromiseFulfilledResult<PutResult> => r.status === "fulfilled",
      )
      const lost = results.filter(
        (r): r is PromiseRejectedResult => r.status === "rejected",
      )
      expect(won).toHaveLength(1)
      expect(lost).toHaveLength(1)
      expect(lost[0]?.reason).toMatchObject({ status: 409 })

      const stored = await withTenant(
        testDb.database,
        CLINIC_A,
        doctorUserId,
        (scope) => getPrescription(scope, raceDeps, PATIENT_A2, VISIT_10),
      )
      const winner = won[0]?.value.dto
      expect(stored.advice).toBe(winner?.advice)
      expect(stored.items.map((i) => i.drugId)).toEqual(
        winner?.items.map((i) => i.drugId),
      )
      expect(stored.items).toHaveLength(1)
    },
  )

  it.skipIf(!isPostgresMode)(
    "creates one prescription when two first saves race (postgres CI only)",
    async () => {
      const results = await runSimultaneously(
        (scope) =>
          putPrescription(scope, raceDeps, PATIENT_A2, VISIT_11, {
            expectedUpdatedAt: null,
            advice: null,
            nextVisitDate: null,
            items: [item(DRUG_C)],
          }),
        (scope) =>
          putPrescription(scope, raceDeps, PATIENT_A2, VISIT_11, {
            expectedUpdatedAt: null,
            advice: null,
            nextVisitDate: null,
            items: [item(DRUG_B)],
          }),
      )
      const won = results.filter(
        (r): r is PromiseFulfilledResult<PutResult> => r.status === "fulfilled",
      )
      const lost = results.filter(
        (r): r is PromiseRejectedResult => r.status === "rejected",
      )
      expect(won).toHaveLength(1)
      expect(won[0]?.value.created).toBe(true)
      expect(lost).toHaveLength(1)
      expect(lost[0]?.reason).toMatchObject({ status: 409 })

      const headers = await testDb.admin.query<{ n: string }>(
        "SELECT count(*)::text AS n FROM public.prescriptions WHERE visit_id = $1",
        [VISIT_11],
      )
      expect(headers.rows[0]?.n).toBe("1")

      const stored = await withTenant(
        testDb.database,
        CLINIC_A,
        doctorUserId,
        (scope) => getPrescription(scope, raceDeps, PATIENT_A2, VISIT_11),
      )
      expect(stored.items.map((i) => i.drugId)).toEqual(
        won[0]?.value.dto.items.map((i) => i.drugId),
      )
      expect(stored.items).toHaveLength(1)
    },
  )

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
