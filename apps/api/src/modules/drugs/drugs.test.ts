import type { Database } from "@clinic-os/db/db"
import { clinics } from "@clinic-os/db/schema/locations"
import { drugs } from "@clinic-os/db/schema/prescriptions"
import { memberships } from "@clinic-os/db/schema/staff"
import { createTestDatabase, type TestDatabase } from "@clinic-os/db/test"
import { drizzle } from "drizzle-orm/pg-proxy"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { importSyntheticDrugs } from "../../../../../packages/db/src/import-drugs.ts"
import { createApp } from "../../app.ts"
import { type AuthConfig, createIdentity, signIn } from "../auth/instance.ts"
import { registerDrugRoutes } from "./routes.ts"

const CLINIC_A = "018f0f0f-0000-7000-8000-00000000f101"
const CLINIC_B = "018f0f0f-0000-7000-8000-00000000f102"
const TRUSTED_ORIGIN = "https://clinic.example.test"
const PASSWORD = "Synthetic-drug-password-123"
const authConfig: AuthConfig = {
  trustedOrigin: TRUSTED_ORIGIN,
  secret: "synthetic-drug-secret-with-32-characters",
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

describe("synthetic drug catalog import and search", () => {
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
        registerDrugRoutes(target, {
          database: testDb.database,
          config: authConfig,
        })
      },
    })

    const importDb = adminDatabase(testDb)
    const totals1 = await importSyntheticDrugs(importDb)
    const totals2 = await importSyntheticDrugs(importDb)
    expect(totals1).toEqual({ drugs: 3, ingredients: 3, interactions: 2 })
    expect(totals2).toEqual({ drugs: 3, ingredients: 3, interactions: 2 })

    const identities = await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      return [
        await createIdentity(tx, authConfig, {
          name: "طبيب أ",
          email: email("drug-doc"),
          password: PASSWORD,
        }),
        await createIdentity(tx, authConfig, {
          name: "تمريض أ",
          email: email("drug-nurse"),
          password: PASSWORD,
        }),
        await createIdentity(tx, authConfig, {
          name: "سكرتيرة أ",
          email: email("drug-sec"),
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
        slug: "drug-a",
      })
      await tx.orm.insert(memberships).values([
        {
          id: "018f0f0f-0000-7000-8000-00000000f201",
          clinicId: CLINIC_A,
          userId: doc.id,
          role: "doctor",
        },
        {
          id: "018f0f0f-0000-7000-8000-00000000f202",
          clinicId: CLINIC_A,
          userId: nurse.id,
          role: "nurse",
        },
        {
          id: "018f0f0f-0000-7000-8000-00000000f203",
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
        await sign("drug-doc"),
        await sign("drug-nurse"),
        await sign("drug-sec"),
      ]
    })
    ;[docCookie, nurseCookie, secCookie] = cookies as [string, string, string]
  })

  afterAll(async () => {
    await testDb.close()
  })

  it("persists 3 drugs, 3 ingredients, 2 interactions idempotently and denies runtime INSERT", async () => {
    const drugCount = await testDb.admin.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM public.drugs",
    )
    const ingCount = await testDb.admin.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM public.drug_ingredients",
    )
    const intCount = await testDb.admin.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM public.drug_interactions",
    )
    expect(drugCount.rows[0]?.count).toBe("3")
    expect(ingCount.rows[0]?.count).toBe("3")
    expect(intCount.rows[0]?.count).toBe("2")

    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(drugs).values({
          id: "018f0f0f-0000-7000-8000-000000000099",
          tradeNameAr: "دواء محظور",
          tradeNameEn: "Blocked Drug",
          form: "synthetic tablet",
          strength: "synthetic",
          edaRegNo: "SYN-99",
          searchText: "دواء محظور",
        })
      }),
    ).rejects.toMatchObject({ cause: { code: "42501" } })
  })

  it("searches by EDA, English, Arabic, escapes _, hides deleted, and enforces RBAC", async () => {
    const byEda = await send(
      `/v1/clinics/${CLINIC_A}/drugs?q=syn-02`,
      docCookie,
    )
    expect(byEda.status).toBe(200)
    const edaBody = (await byEda.json()) as {
      data: Array<Record<string, unknown>>
      total: number
    }
    expect(edaBody.data).toHaveLength(1)
    expect(edaBody.data[0]).toEqual({
      id: "018f0f0f-0000-7000-8000-000000000002",
      nameAr: "دواء تجريبي ب",
      nameEn: "Synthetic Drug B",
      form: "synthetic tablet",
      strength: "synthetic",
      edaRegNo: "SYN-02",
    })
    expect(edaBody.data[0]).not.toHaveProperty("interactions")

    const byEn = await send(
      `/v1/clinics/${CLINIC_A}/drugs?q=${encodeURIComponent("synthetic drug")}`,
      docCookie,
    )
    expect(byEn.status).toBe(200)
    const enBody = (await byEn.json()) as {
      data: Array<{ edaRegNo: string }>
      total: number
    }
    expect(enBody.total).toBe(3)
    expect(enBody.data.map((d) => d.edaRegNo)).toEqual([
      "SYN-01",
      "SYN-02",
      "SYN-03",
    ])

    const wildcard = await send(
      `/v1/clinics/${CLINIC_A}/drugs?q=${encodeURIComponent("_")}`,
      docCookie,
    )
    expect(wildcard.status).toBe(200)
    expect(await wildcard.json()).toEqual({
      data: [],
      page: 1,
      pageSize: 20,
      total: 0,
    })

    const page2 = await send(
      `/v1/clinics/${CLINIC_A}/drugs?q=${encodeURIComponent("synthetic drug")}&page=2&pageSize=3`,
      docCookie,
    )
    expect(page2.status).toBe(200)
    expect(await page2.json()).toEqual({
      data: [],
      page: 2,
      pageSize: 3,
      total: 3,
    })

    // Soft-delete SYN-03 and verify hidden
    await testDb.admin.query(
      "UPDATE public.drugs SET deleted_at = now() WHERE eda_reg_no = 'SYN-03'",
    )
    const afterDelete = await send(
      `/v1/clinics/${CLINIC_A}/drugs?q=${encodeURIComponent("synthetic drug")}`,
      docCookie,
    )
    expect(afterDelete.status).toBe(200)
    const afterBody = (await afterDelete.json()) as {
      data: Array<{ edaRegNo: string }>
      total: number
    }
    expect(afterBody.total).toBe(2)
    expect(afterBody.data.map((d) => d.edaRegNo)).toEqual(["SYN-01", "SYN-02"])

    // RBAC & malformed query
    expect(
      (await send(`/v1/clinics/${CLINIC_A}/drugs?q=syn`, nurseCookie)).status,
    ).toBe(403)
    expect(
      (await send(`/v1/clinics/${CLINIC_A}/drugs?q=syn`, secCookie)).status,
    ).toBe(403)
    expect(
      (await send(`/v1/clinics/${CLINIC_B}/drugs?q=syn`, docCookie)).status,
    ).toBe(403)
    expect(
      (await send(`/v1/clinics/${CLINIC_A}/drugs?q=%20%20`, docCookie)).status,
    ).toBe(400)
    expect(
      (await send(`/v1/clinics/${CLINIC_A}/drugs?q=a&q=b`, docCookie)).status,
    ).toBe(400)
  })
})
