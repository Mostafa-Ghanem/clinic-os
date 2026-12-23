import { branches, clinics } from "@clinic-os/db/schema/locations"
import { patients } from "@clinic-os/db/schema/patients"
import { services } from "@clinic-os/db/schema/services"
import { memberships } from "@clinic-os/db/schema/staff"
import { createTestDatabase, type TestDatabase } from "@clinic-os/db/test"
import { cairoDate } from "@clinic-os/shared/free-slots"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { createApp } from "../../app.ts"
import { type AuthConfig, createIdentity, signIn } from "../auth/instance.ts"

// Real lane wiring: createApp composes the billing and cashbox routes, and
// every request carries the session cookie and the trusted Origin.

const CLINIC_A = "018f0f0f-0000-7000-8000-00000003a001"
const CLINIC_B = "018f0f0f-0000-7000-8000-00000003b001"
const BRANCH_A = "018f0f0f-0000-7000-8000-00000003a011"
const SERVICE_A = "018f0f0f-0000-7000-8000-00000003a021"
const PATIENT_A = "018f0f0f-0000-7000-8000-00000003a031"
const TRUSTED_ORIGIN = "https://clinic.example.test"
const PASSWORD = "Synthetic-lane-password-123"
const authConfig: AuthConfig = {
  trustedOrigin: TRUSTED_ORIGIN,
  secret: "synthetic-lane-secret-with-32-characters",
}
const email = (local: string) =>
  `${local}${String.fromCharCode(64)}example.test`
const base = `/v1/clinics/${CLINIC_A}`
const patientBase = `${base}/patients/${PATIENT_A}`

// Version 4 shaped keys satisfy the request-key pattern.
const rk = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`

type Envelope = { readonly data: Record<string, unknown> }

function toCookieHeader(setCookies: readonly string[]): string {
  return setCookies
    .map((cookie) => cookie.split(";", 1)[0] ?? "")
    .filter((pair) => pair.length > 0)
    .join("; ")
}

describe("billing and cashbox lane (real route wiring)", () => {
  let testDb: TestDatabase
  let app: ReturnType<typeof createApp>
  let ownerCookie = ""
  let secretaryCookie = ""
  let ownerBCookie = ""

  function send(
    path: string,
    options: {
      readonly method?: string
      readonly cookie?: string
      readonly body?: unknown
    } = {},
  ) {
    const headers = new Headers({ origin: TRUSTED_ORIGIN })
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

  async function json(
    path: string,
    options: Parameters<typeof send>[1] = {},
  ): Promise<{ status: number; body: Envelope }> {
    const response = await send(path, options)
    return { status: response.status, body: await response.json() }
  }

  beforeAll(async () => {
    testDb = await createTestDatabase()
    app = createApp({
      logger: () => {},
      auth: { database: testDb.database, config: authConfig },
    })

    const identities = await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      return [
        await createIdentity(tx, authConfig, {
          name: "مالك أ",
          email: email("lane-owner"),
          password: PASSWORD,
        }),
        await createIdentity(tx, authConfig, {
          name: "سكرتيرة أ",
          email: email("lane-sec"),
          password: PASSWORD,
        }),
        await createIdentity(tx, authConfig, {
          name: "مالك ب",
          email: email("lane-owner-b"),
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
    secretaryCookie = cookies[1] ?? ""
    ownerBCookie = cookies[2] ?? ""

    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_A)
      await tx.orm.insert(clinics).values({
        id: CLINIC_A,
        name: "عيادة الحزمة أ",
        slug: "lane-a",
      })
      await tx.orm.insert(memberships).values([
        {
          id: "018f0f0f-0000-7000-8000-00000003a201",
          clinicId: CLINIC_A,
          userId: identities[0].id,
          role: "owner",
        },
        {
          id: "018f0f0f-0000-7000-8000-00000003a202",
          clinicId: CLINIC_A,
          userId: identities[1].id,
          role: "secretary",
        },
      ])
      await tx.orm.insert(branches).values({
        id: BRANCH_A,
        clinicId: CLINIC_A,
        name: "فرع أ",
      })
      await tx.orm.insert(services).values({
        id: SERVICE_A,
        clinicId: CLINIC_A,
        nameAr: "كشف",
        nameEn: "Consult",
        kind: "consultation",
        durationMin: 30,
        pricePiastres: 10000,
      })
      await tx.orm.insert(patients).values({
        id: PATIENT_A,
        clinicId: CLINIC_A,
        fullName: "مريض أ",
        fullNameNormalized: "مريض ا",
        sex: "unknown",
      })
    })
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_B)
      await tx.orm.insert(clinics).values({
        id: CLINIC_B,
        name: "عيادة الحزمة ب",
        slug: "lane-b",
      })
      await tx.orm.insert(memberships).values({
        id: "018f0f0f-0000-7000-8000-00000003b201",
        clinicId: CLINIC_B,
        userId: identities[2].id,
        role: "owner",
      })
    })
  })

  afterAll(async () => {
    await testDb.close()
  })

  it("runs the owner day: charge, cash in and out, void, expense, close and report", async () => {
    const opened = await json(`${base}/cashboxes`, {
      method: "POST",
      cookie: ownerCookie,
      body: { branchId: BRANCH_A, openingPiastres: 10000 },
    })
    expect(opened.status).toBe(201)
    const boxId = opened.body.data.id as string

    const charge = await json(`${patientBase}/charges`, {
      method: "POST",
      cookie: ownerCookie,
      body: {
        serviceId: SERVICE_A,
        appointmentId: null,
        discountPiastres: 1000,
        requestKey: rk(1),
      },
    })
    expect(charge.status).toBe(201)
    expect(charge.body.data.netPiastres).toBe(9000)
    const chargeId = charge.body.data.id as string

    const payment = await json(`${patientBase}/payments`, {
      method: "POST",
      cookie: ownerCookie,
      body: {
        branchId: BRANCH_A,
        chargeId,
        amountPiastres: 4000,
        method: "cash",
        reference: null,
        cashboxId: boxId,
        requestKey: rk(2),
      },
    })
    expect(payment.status).toBe(201)
    const paymentId = payment.body.data.id as string

    for (const [amount, key] of [
      [1500, 3],
      [2500, 4],
    ] as const) {
      const refund = await json(
        `${patientBase}/payments/${paymentId}/refunds`,
        {
          method: "POST",
          cookie: ownerCookie,
          body: {
            amountPiastres: amount,
            reason: "رد",
            cashboxId: boxId,
            requestKey: rk(key),
          },
        },
      )
      expect(refund.status).toBe(201)
    }

    const blockedVoid = await json(`${patientBase}/charges/${chargeId}/voids`, {
      method: "POST",
      cookie: secretaryCookie,
      body: { reason: "خطأ", requestKey: rk(5) },
    })
    expect(blockedVoid.status).toBe(403)

    const voided = await json(`${patientBase}/charges/${chargeId}/voids`, {
      method: "POST",
      cookie: ownerCookie,
      body: { reason: "إلغاء", requestKey: rk(6) },
    })
    expect(voided.status).toBe(201)
    expect(voided.body.data.amountPiastres).toBe(9000)

    const expense = await json(`${base}/cashboxes/${boxId}/expenses`, {
      method: "POST",
      cookie: ownerCookie,
      body: {
        category: "supplies",
        amountPiastres: 1000,
        note: null,
        requestKey: rk(7),
      },
    })
    expect(expense.status).toBe(201)

    const closed = await json(`${base}/cashboxes/${boxId}/close`, {
      method: "POST",
      cookie: ownerCookie,
      body: { countedPiastres: 8900 },
    })
    expect(closed.status).toBe(200)
    expect(closed.body.data.expectedPiastres).toBe(9000)
    expect(closed.body.data.differencePiastres).toBe(-100)

    const ledger = await json(`${patientBase}/billing?page=1`, {
      cookie: ownerCookie,
    })
    expect(ledger.body.data.balancePiastres).toBe(0)

    const receipt = await json(`${patientBase}/payments/${paymentId}/receipt`, {
      cookie: ownerCookie,
    })
    const receiptPayment = receipt.body.data.payment as Record<string, unknown>
    expect(receiptPayment.amountPiastres).toBe(4000)
    expect(receiptPayment.refundedPiastres).toBe(4000)

    const otherClinic = await json(
      `/v1/clinics/${CLINIC_B}/patients/${PATIENT_A}/payments/${paymentId}/receipt`,
      { cookie: ownerBCookie },
    )
    expect(otherClinic.status).toBe(404)

    const report = await json(
      `${base}/cashbox-report?branchId=${BRANCH_A}&date=${cairoDate(new Date().toISOString())}`,
      { cookie: ownerCookie },
    )
    expect(report.status).toBe(200)
    const data = report.body.data
    const nonCash = data.nonCash as Array<Record<string, unknown>>
    expect(data.cashPaymentPiastres).toBe(4000)
    expect(data.cashRefundPiastres).toBe(4000)
    expect(data.expensePiastres).toBe(1000)
    expect(data.netCashMovementPiastres).toBe(-1000)
    expect(data.drawers).toHaveLength(1)
    expect(nonCash).toHaveLength(4)
    for (const row of nonCash) {
      expect(row.paymentPiastres).toBe(0)
      expect(row.refundPiastres).toBe(0)
    }
  })
})
