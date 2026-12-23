import type { Database } from "@clinic-os/db/db"
import { clinics } from "@clinic-os/db/schema/locations"
import { icd10Codes } from "@clinic-os/db/schema/patient-records"
import { memberships } from "@clinic-os/db/schema/staff"
import { createTestDatabase, type TestDatabase } from "@clinic-os/db/test"
import { icdCodePageSchema } from "@clinic-os/shared/visits"
import { drizzle } from "drizzle-orm/pg-proxy"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { importSyntheticIcd } from "../../../../../packages/db/src/import-icd.ts"
import { createApp } from "../../app.ts"
import { type AuthConfig, createIdentity, signIn } from "../auth/instance.ts"
import { registerIcdRoutes } from "./routes.ts"

const CLINIC_A = "018f0f0f-0000-7000-8000-00000000e001"
const CLINIC_B = "018f0f0f-0000-7000-8000-00000000e002"
const TRUSTED_ORIGIN = "https://clinic.example.test"
const PASSWORD = "Synthetic-icd-password-123"
const authConfig: AuthConfig = {
  trustedOrigin: TRUSTED_ORIGIN,
  secret: "synthetic-icd-secret-with-32-characters",
}
const email = (local: string) =>
  `${local}${String.fromCharCode(64)}example.test`

function toCookieHeader(setCookies: readonly string[]): string {
  return setCookies
    .map((cookie) => cookie.split(";", 1)[0] ?? "")
    .filter((pair) => pair.length > 0)
    .join("; ")
}

function adminDatabase(testDb: TestDatabase): Database {
  if (testDb.mode === "pglite") {
    return testDb.database
  }
  const orm = drizzle(async (sqlText, params) => {
    const result = await testDb.admin.query(sqlText, params)
    return { rows: result.rows }
  })
  return {
    async close() {},
    transaction(run) {
      return run({
        orm,
        query: (sqlText, params) => testDb.admin.query(sqlText, params),
        async setRole() {
          throw new Error("Admin adapter does not switch roles")
        },
        async setLocal() {
          throw new Error("Admin adapter does not set locals")
        },
      })
    },
  }
}

describe("synthetic ICD-10 catalog import and search", () => {
  let testDb: TestDatabase
  let app: ReturnType<typeof createApp>
  let docCookie: string
  let nurseCookie: string
  let secCookie: string

  function send(path: string, cookie?: string) {
    const headers = new Headers({ origin: TRUSTED_ORIGIN })
    if (cookie !== undefined) headers.set("cookie", cookie)
    return app.request(path, { method: "GET", headers })
  }

  beforeAll(async () => {
    testDb = await createTestDatabase()
    app = createApp({
      logger: () => {},
      mountFeatures: (target) => {
        registerIcdRoutes(target, {
          database: testDb.database,
          config: authConfig,
        })
      },
    })

    const importDb = adminDatabase(testDb)
    const count1 = await importSyntheticIcd(importDb)
    const count2 = await importSyntheticIcd(importDb)
    expect(count1).toBe(2)
    expect(count2).toBe(2)

    const identities = await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      return [
        await createIdentity(tx, authConfig, {
          name: "طبيب أ",
          email: email("icd-doc"),
          password: PASSWORD,
        }),
        await createIdentity(tx, authConfig, {
          name: "تمريض أ",
          email: email("icd-nurse"),
          password: PASSWORD,
        }),
        await createIdentity(tx, authConfig, {
          name: "سكرتيرة أ",
          email: email("icd-sec"),
          password: PASSWORD,
        }),
      ]
    })
    const [doc, nurse, sec] = identities
    if (!doc || !nurse || !sec) throw new Error("Missing identities")

    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_A)
      await tx.orm.insert(clinics).values({
        id: CLINIC_A,
        name: "عيادة أ",
        slug: "icd-a",
      })
      await tx.orm.insert(memberships).values([
        {
          id: "018f0f0f-0000-7000-8000-00000000e201",
          clinicId: CLINIC_A,
          userId: doc.id,
          role: "doctor",
        },
        {
          id: "018f0f0f-0000-7000-8000-00000000e202",
          clinicId: CLINIC_A,
          userId: nurse.id,
          role: "nurse",
        },
        {
          id: "018f0f0f-0000-7000-8000-00000000e203",
          clinicId: CLINIC_A,
          userId: sec.id,
          role: "secretary",
        },
      ])
    })

    const cookies = await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      const sign = async (local: string) =>
        toCookieHeader(
          (
            await signIn(
              tx,
              authConfig,
              { email: email(local), password: PASSWORD },
              new Headers(),
            )
          ).cookies,
        )
      return [
        await sign("icd-doc"),
        await sign("icd-nurse"),
        await sign("icd-sec"),
      ]
    })
    ;[docCookie, nurseCookie, secCookie] = cookies as [string, string, string]
  })

  afterAll(async () => {
    await testDb.close()
  })

  it("denies runtime INSERT with 42501 and keeps two idempotent rows", async () => {
    const rows = await testDb.admin.query<{ code: string }>(
      "SELECT code FROM public.icd10_codes ORDER BY code",
    )
    expect(rows.rows.map((r) => r.code)).toEqual(["Z99.ZZ01", "Z99.ZZ02"])

    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(icd10Codes).values({
          code: "Z99.ZZ99",
          labelEn: "Synthetic Blocked",
          labelAr: null,
          searchText: "synthetic blocked",
        })
      }),
    ).rejects.toMatchObject({ cause: { code: "42501" } })
  })

  it("searches by code, Arabic, and English prefix, escapes LIKE, and enforces RBAC", async () => {
    const byCode = await send(
      `/v1/clinics/${CLINIC_A}/icd10?q=z99.zz`,
      docCookie,
    )
    expect(byCode.status).toBe(200)
    expect(
      icdCodePageSchema
        .parse(await byCode.json())
        .data.map((item) => item.code),
    ).toEqual(["Z99.ZZ01", "Z99.ZZ02"])

    const byAr = await send(
      `/v1/clinics/${CLINIC_A}/icd10?q=${encodeURIComponent("تشخيص")}`,
      nurseCookie,
    )
    expect(byAr.status).toBe(200)
    expect(
      icdCodePageSchema.parse(await byAr.json()).data.map((item) => item.code),
    ).toEqual(["Z99.ZZ01"])

    const byEnB = await send(
      `/v1/clinics/${CLINIC_A}/icd10?q=${encodeURIComponent("synthetic b")}`,
      docCookie,
    )
    expect(byEnB.status).toBe(200)
    expect(
      icdCodePageSchema.parse(await byEnB.json()).data.map((item) => item.code),
    ).toEqual(["Z99.ZZ02"])

    const byEnA = await send(
      `/v1/clinics/${CLINIC_A}/icd10?q=${encodeURIComponent("synthetic a")}`,
      docCookie,
    )
    expect(byEnA.status).toBe(200)
    expect(
      icdCodePageSchema.parse(await byEnA.json()).data.map((item) => item.code),
    ).toEqual(["Z99.ZZ01"])

    const wildcard = await send(
      `/v1/clinics/${CLINIC_A}/icd10?q=${encodeURIComponent("%")}`,
      docCookie,
    )
    expect(wildcard.status).toBe(200)
    expect(icdCodePageSchema.parse(await wildcard.json())).toEqual({
      data: [],
      page: 1,
      pageSize: 20,
      total: 0,
    })

    const page2 = await send(
      `/v1/clinics/${CLINIC_A}/icd10?q=z99.zz&page=2&pageSize=2`,
      docCookie,
    )
    expect(page2.status).toBe(200)
    expect(icdCodePageSchema.parse(await page2.json())).toEqual({
      data: [],
      page: 2,
      pageSize: 2,
      total: 2,
    })

    const blank = await send(
      `/v1/clinics/${CLINIC_A}/icd10?q=${encodeURIComponent("   ")}`,
      docCookie,
    )
    expect(blank.status).toBe(400)

    const repeated = await send(
      `/v1/clinics/${CLINIC_A}/icd10?q=a&q=b`,
      docCookie,
    )
    expect(repeated.status).toBe(400)

    const sec = await send(`/v1/clinics/${CLINIC_A}/icd10?q=z99.zz`, secCookie)
    expect(sec.status).toBe(403)

    const foreign = await send(
      `/v1/clinics/${CLINIC_B}/icd10?q=z99.zz`,
      docCookie,
    )
    expect(foreign.status).toBe(403)
  })
})
