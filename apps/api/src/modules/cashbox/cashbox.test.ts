import { randomUUID } from "node:crypto"
import { auditLog } from "@clinic-os/db/schema/audit"
import { branches, clinics } from "@clinic-os/db/schema/locations"
import { memberships } from "@clinic-os/db/schema/staff"
import { createTestDatabase, type TestDatabase } from "@clinic-os/db/test"
import { and, eq } from "drizzle-orm"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { createApp } from "../../app.ts"
import { type AuthConfig, createIdentity, signIn } from "../auth/instance.ts"
import { registerCashboxRoutes } from "./routes.ts"

const CLINIC_A = "018f0f0f-0000-7000-8000-00000000b001"
const CLINIC_B = "018f0f0f-0000-7000-8000-00000000b002"
const BR_A = "018f0f0f-0000-7000-8000-00000000b011"
const BR_B = "018f0f0f-0000-7000-8000-00000000b012"

const TRUSTED_ORIGIN = "https://clinic.example.test"
const PASSWORD = "Synthetic-cashbox-password-123"
const authConfig: AuthConfig = {
  trustedOrigin: TRUSTED_ORIGIN,
  secret: "synthetic-cashbox-secret-with-32-characters",
}
const FIXED_NOW = new Date("2026-01-07T10:00:00.000Z")
const email = (local: string) =>
  `${local}${String.fromCharCode(64)}example.test`
const base = `/v1/clinics/${CLINIC_A}`

function toCookieHeader(setCookies: readonly string[]): string {
  return setCookies
    .map((cookie) => cookie.split(";", 1)[0] ?? "")
    .filter((pair) => pair.length > 0)
    .join("; ")
}

interface SendOptions {
  readonly method?: string
  readonly cookie?: string
  readonly origin?: string
  readonly body?: unknown
}

describe("cashbox HTTP routes", () => {
  let testDb: TestDatabase
  let app: ReturnType<typeof createApp>
  let ownerCookie: string
  let secretaryCookie: string
  let accountantCookie: string
  let doctorCookie: string
  let ownerBCookie: string
  let ownerId = ""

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

  beforeAll(async () => {
    testDb = await createTestDatabase()
    app = createApp({
      logger: () => {},
      mountFeatures: (instance) =>
        registerCashboxRoutes(instance, {
          database: testDb.database,
          config: authConfig,
          clock: () => FIXED_NOW,
        }),
    })

    const identities = await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      return [
        await createIdentity(tx, authConfig, {
          name: "مالك أ",
          email: email("cash-http-owner"),
          password: PASSWORD,
        }),
        await createIdentity(tx, authConfig, {
          name: "سكرتيرة أ",
          email: email("cash-http-sec"),
          password: PASSWORD,
        }),
        await createIdentity(tx, authConfig, {
          name: "محاسب أ",
          email: email("cash-http-acc"),
          password: PASSWORD,
        }),
        await createIdentity(tx, authConfig, {
          name: "طبيب أ",
          email: email("cash-http-doc"),
          password: PASSWORD,
        }),
        await createIdentity(tx, authConfig, {
          name: "مالك ب",
          email: email("cash-http-owner-b"),
          password: PASSWORD,
        }),
      ] as const
    })

    const headers = new Headers({ origin: TRUSTED_ORIGIN })
    const cookies = await testDb.database.transaction(async (tx) => {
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
    ownerCookie = cookies[0] ?? ""
    ownerId = identities[0].id
    secretaryCookie = cookies[1] ?? ""
    accountantCookie = cookies[2] ?? ""
    doctorCookie = cookies[3] ?? ""
    ownerBCookie = cookies[4] ?? ""

    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_A)
      await tx.orm.insert(clinics).values({
        id: CLINIC_A,
        name: "عيادة الصندوق أ",
        slug: "cash-http-a",
      })
      await tx.orm.insert(memberships).values([
        {
          id: "018f0f0f-0000-7000-8000-00000000b101",
          clinicId: CLINIC_A,
          userId: identities[0].id,
          role: "owner",
        },
        {
          id: "018f0f0f-0000-7000-8000-00000000b102",
          clinicId: CLINIC_A,
          userId: identities[1].id,
          role: "secretary",
        },
        {
          id: "018f0f0f-0000-7000-8000-00000000b103",
          clinicId: CLINIC_A,
          userId: identities[2].id,
          role: "accountant",
        },
        {
          id: "018f0f0f-0000-7000-8000-00000000b104",
          clinicId: CLINIC_A,
          userId: identities[3].id,
          role: "doctor",
        },
      ])
      await tx.orm
        .insert(branches)
        .values({ id: BR_A, clinicId: CLINIC_A, name: "فرع أ" })
    })
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_B)
      await tx.orm.insert(clinics).values({
        id: CLINIC_B,
        name: "عيادة الصندوق ب",
        slug: "cash-http-b",
      })
      await tx.orm.insert(memberships).values({
        id: "018f0f0f-0000-7000-8000-00000000b105",
        clinicId: CLINIC_B,
        userId: identities[4].id,
        role: "owner",
      })
      await tx.orm
        .insert(branches)
        .values({ id: BR_B, clinicId: CLINIC_B, name: "فرع ب" })
    })
  })

  afterAll(async () => {
    await testDb?.close()
  })

  it("requires a session for every cashbox route", async () => {
    const response = await send(`${base}/cashboxes/open?branchId=${BR_A}`)
    expect(response.status).toBe(401)
    expect(response.headers.get("cache-control")).toBe("no-store")
  })

  it("opens, adds an expense, reads, and closes a drawer with the stated figures", async () => {
    const opened = await send(`${base}/cashboxes`, {
      method: "POST",
      cookie: secretaryCookie,
      body: { branchId: BR_A, openingPiastres: 10000 },
    })
    expect(opened.status).toBe(201)
    const openBody = (await opened.json()) as {
      data: { id: string; openedAt: string; expectedPiastres: number }
    }
    expect(openBody.data.openedAt).toMatch(/\.\d{3}Z$/)
    expect(openBody.data.expectedPiastres).toBe(10000)
    const cashboxId = openBody.data.id

    const current = await send(`${base}/cashboxes/open?branchId=${BR_A}`, {
      cookie: secretaryCookie,
    })
    expect(current.status).toBe(200)
    expect(await current.json()).toMatchObject({
      data: { id: cashboxId, expectedPiastres: 10000 },
    })

    const key = randomUUID()
    const expenseBody = {
      category: "supplies",
      amountPiastres: 1000,
      note: null,
      requestKey: key,
    }
    const expense = await send(`${base}/cashboxes/${cashboxId}/expenses`, {
      method: "POST",
      cookie: secretaryCookie,
      body: expenseBody,
    })
    expect(expense.status).toBe(201)
    const expenseId = ((await expense.json()) as { data: { id: string } }).data
      .id

    const replay = await send(`${base}/cashboxes/${cashboxId}/expenses`, {
      method: "POST",
      cookie: secretaryCookie,
      body: expenseBody,
    })
    expect(replay.status).toBe(200)
    expect(((await replay.json()) as { data: { id: string } }).data.id).toBe(
      expenseId,
    )

    const afterExpense = await send(`${base}/cashboxes/open?branchId=${BR_A}`, {
      cookie: secretaryCookie,
    })
    expect(await afterExpense.json()).toMatchObject({
      data: { expectedPiastres: 9000 },
    })

    const closed = await send(`${base}/cashboxes/${cashboxId}/close`, {
      method: "POST",
      cookie: secretaryCookie,
      body: { countedPiastres: 8900 },
    })
    expect(closed.status).toBe(200)
    const closedBody = (await closed.json()) as {
      data: { differencePiastres: number; closedBy: string }
    }
    expect(closedBody.data.differencePiastres).toBe(-100)

    const repeat = await send(`${base}/cashboxes/${cashboxId}/close`, {
      method: "POST",
      cookie: secretaryCookie,
      body: { countedPiastres: 8900 },
    })
    expect(repeat.status).toBe(200)
    expect(await repeat.json()).toEqual(closedBody)

    const wrongCount = await send(`${base}/cashboxes/${cashboxId}/close`, {
      method: "POST",
      cookie: secretaryCookie,
      body: { countedPiastres: 9000 },
    })
    expect(wrongCount.status).toBe(409)

    const expenseAfterClose = await send(
      `${base}/cashboxes/${cashboxId}/expenses`,
      {
        method: "POST",
        cookie: secretaryCookie,
        body: { ...expenseBody, requestKey: randomUUID() },
      },
    )
    expect(expenseAfterClose.status).toBe(409)

    const replayAfterClose = await send(
      `${base}/cashboxes/${cashboxId}/expenses`,
      {
        method: "POST",
        cookie: secretaryCookie,
        body: expenseBody,
      },
    )
    expect(replayAfterClose.status).toBe(200)

    const report = await send(
      `${base}/cashbox-report?branchId=${BR_A}&date=2026-01-07`,
      { cookie: accountantCookie },
    )
    expect(report.status).toBe(200)
    expect(report.headers.get("cache-control")).toBe("no-store")
    const reportBody = (await report.json()) as {
      data: {
        expensePiastres: number
        closedCount: number
        closedDifferencePiastres: number
        drawers: { id: string; differencePiastres: number | null }[]
      }
    }
    expect(reportBody.data).toMatchObject({
      expensePiastres: 1000,
      closedCount: 1,
      closedDifferencePiastres: -100,
    })
    expect(reportBody.data.drawers).toEqual([
      expect.objectContaining({ id: cashboxId, differencePiastres: -100 }),
    ])
  })

  it("keeps closing to the drawer's user or the owner, and writes one audit row", async () => {
    const opened = await send(`${base}/cashboxes`, {
      method: "POST",
      cookie: secretaryCookie,
      body: { branchId: BR_A, openingPiastres: 4000 },
    })
    const cashboxId = ((await opened.json()) as { data: { id: string } }).data
      .id

    const accountantClose = await send(`${base}/cashboxes/${cashboxId}/close`, {
      method: "POST",
      cookie: accountantCookie,
      body: { countedPiastres: 4000 },
    })
    expect(accountantClose.status).toBe(403)

    const ownerClose = await send(`${base}/cashboxes/${cashboxId}/close`, {
      method: "POST",
      cookie: ownerCookie,
      body: { countedPiastres: 4000 },
    })
    expect(ownerClose.status).toBe(200)
    const closed = (await ownerClose.json()) as { data: { closedBy: string } }
    expect(closed.data.closedBy).toBe(ownerId)

    const rows = await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_A)
      return tx.orm
        .select({ id: auditLog.id })
        .from(auditLog)
        .where(
          and(
            eq(auditLog.clinicId, CLINIC_A),
            eq(auditLog.entity, "cashbox_session"),
            eq(auditLog.entityId, cashboxId),
            eq(auditLog.action, "update"),
          ),
        )
    })
    expect(rows).toHaveLength(1)
  })

  it("keeps reads and writes behind their permissions and the trusted Origin", async () => {
    const doctorReport = await send(
      `${base}/cashbox-report?branchId=${BR_A}&date=2026-01-07`,
      { cookie: doctorCookie },
    )
    expect(doctorReport.status).toBe(403)

    const doctorOpen = await send(`${base}/cashboxes/open?branchId=${BR_A}`, {
      cookie: doctorCookie,
    })
    expect(doctorOpen.status).toBe(403)

    const wrongOrigin = await send(`${base}/cashboxes`, {
      method: "POST",
      cookie: secretaryCookie,
      origin: "https://evil.example.test",
      body: { branchId: BR_A, openingPiastres: 1 },
    })
    expect(wrongOrigin.status).toBe(403)
  })

  it("keeps the branch under its own clinic and rejects foreign branches with 404", async () => {
    const foreignOpen = await send(`${base}/cashboxes/open?branchId=${BR_B}`, {
      cookie: secretaryCookie,
    })
    expect(foreignOpen.status).toBe(404)

    const foreignReport = await send(
      `${base}/cashbox-report?branchId=${BR_B}&date=2026-01-07`,
      { cookie: accountantCookie },
    )
    expect(foreignReport.status).toBe(404)

    const foreignOwner = await send(
      `/v1/clinics/${CLINIC_B}/cashboxes/open?branchId=${BR_A}`,
      { cookie: ownerBCookie },
    )
    expect(foreignOwner.status).toBe(404)
  })

  it("rejects stray, duplicate and out-of-range query keys and unknown body keys", async () => {
    const stray = await send(
      `${base}/cashbox-report?branchId=${BR_A}&date=2026-01-07&extra=1`,
      { cookie: accountantCookie },
    )
    expect(stray.status).toBe(400)

    const duplicate = await send(
      `${base}/cashbox-report?branchId=${BR_A}&branchId=${BR_A}&date=2026-01-07`,
      { cookie: accountantCookie },
    )
    expect(duplicate.status).toBe(400)

    for (const date of ["1999-12-31", "2100-01-01", "2026-02-30", "2026-1-7"]) {
      const response = await send(
        `${base}/cashbox-report?branchId=${BR_A}&date=${date}`,
        { cookie: accountantCookie },
      )
      expect(response.status, date).toBe(400)
    }

    const extraBody = await send(`${base}/cashboxes`, {
      method: "POST",
      cookie: secretaryCookie,
      body: { branchId: BR_A, openingPiastres: 1, userId: CLINIC_B },
    })
    expect(extraBody.status).toBe(400)
  })
})
