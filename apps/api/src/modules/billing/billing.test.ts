import { cashboxSessions } from "@clinic-os/db/schema/billing"
import { branches, clinics } from "@clinic-os/db/schema/locations"
import { patients } from "@clinic-os/db/schema/patients"
import { services } from "@clinic-os/db/schema/services"
import { memberships } from "@clinic-os/db/schema/staff"
import { createTestDatabase, type TestDatabase } from "@clinic-os/db/test"
import {
  billingPatientListSchema,
  ledgerSchema,
  receiptSchema,
  refundDtoSchema,
  voidDtoSchema,
} from "@clinic-os/shared/billing"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { createApp } from "../../app.ts"
import { type AuthConfig, createIdentity, signIn } from "../auth/instance.ts"
import { registerBillingRoutes } from "./routes.ts"

const CLINIC_A = "018f0f0f-0000-7000-8000-00000002a001"
const CLINIC_B = "018f0f0f-0000-7000-8000-00000002b001"
const BRANCH_A = "018f0f0f-0000-7000-8000-00000002a401"
const SERVICE_A = "018f0f0f-0000-7000-8000-00000002a601"
const PATIENT_A = "018f0f0f-0000-7000-8000-00000002a801"
const PATIENT_B = "018f0f0f-0000-7000-8000-00000002b801"
const BOX_ACC = "018f0f0f-0000-7000-8000-00000002a901"
const TRUSTED_ORIGIN = "https://clinic.example.test"
const PASSWORD = "Synthetic-billing-password-123"
const authConfig: AuthConfig = {
  trustedOrigin: TRUSTED_ORIGIN,
  secret: "synthetic-billing-secret-with-32-chars",
}
const rk = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`
const email = (local: string) =>
  `${local}${String.fromCharCode(64)}example.test`

function toCookieHeader(setCookies: readonly string[]): string {
  return setCookies
    .map((cookie) => cookie.split(";", 1)[0] ?? "")
    .filter((pair) => pair.length > 0)
    .join("; ")
}

function makeIdGen() {
  let n = 0x3000
  return () => {
    n += 1
    return `018f0f0f-0005-7000-8000-${n.toString(16).padStart(12, "0")}`
  }
}

describe("billing HTTP routes", () => {
  let testDb: TestDatabase
  let app: ReturnType<typeof createApp>
  let ownerCookie: string
  let accCookie: string
  let secCookie: string
  let docCookie: string

  function send(
    path: string,
    options: {
      readonly method?: string
      readonly cookie?: string
      readonly origin?: string
      readonly body?: unknown
    } = {},
  ) {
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
    let recSeq = 0
    app = createApp({
      logger: () => {},
      mountFeatures: (target) => {
        registerBillingRoutes(target, {
          database: testDb.database,
          config: authConfig,
          clock: () => new Date("2026-01-07T10:00:00.000Z"),
          newId: makeIdGen(),
          receiptNumber: () => `REC-${String(++recSeq).padStart(6, "0")}`,
        })
      },
    })

    const identities = await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      return [
        await createIdentity(tx, authConfig, {
          name: "مالك أ",
          email: email("bill-owner"),
          password: PASSWORD,
        }),
        await createIdentity(tx, authConfig, {
          name: "محاسب أ",
          email: email("bill-acc"),
          password: PASSWORD,
        }),
        await createIdentity(tx, authConfig, {
          name: "سكرتيرة أ",
          email: email("bill-sec"),
          password: PASSWORD,
        }),
        await createIdentity(tx, authConfig, {
          name: "طبيب أ",
          email: email("bill-doc"),
          password: PASSWORD,
        }),
      ]
    })
    const [owner, acc, sec, doc] = identities
    if (!owner || !acc || !sec || !doc) throw new Error("Missing identities")

    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_A)
      await tx.orm.insert(clinics).values({
        id: CLINIC_A,
        name: "عيادة أ",
        slug: "bill-a",
      })
      await tx.orm.insert(memberships).values([
        {
          id: "018f0f0f-0000-7000-8000-00000002a201",
          clinicId: CLINIC_A,
          userId: owner.id,
          role: "owner",
        },
        {
          id: "018f0f0f-0000-7000-8000-00000002a202",
          clinicId: CLINIC_A,
          userId: acc.id,
          role: "accountant",
        },
        {
          id: "018f0f0f-0000-7000-8000-00000002a203",
          clinicId: CLINIC_A,
          userId: sec.id,
          role: "secretary",
        },
        {
          id: "018f0f0f-0000-7000-8000-00000002a204",
          clinicId: CLINIC_A,
          userId: doc.id,
          role: "doctor",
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
        pricePiastres: 9000,
      })
      await tx.orm.insert(patients).values({
        id: PATIENT_A,
        clinicId: CLINIC_A,
        fullName: "مريض أ",
        fullNameNormalized: "مريض ا",
        sex: "unknown",
      })
      await tx.orm.insert(cashboxSessions).values({
        id: BOX_ACC,
        clinicId: CLINIC_A,
        branchId: BRANCH_A,
        userId: acc.id,
        openedAt: "2026-01-07T07:00:00.000Z",
        openingPiastres: 5000,
      })
    })

    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_B)
      await tx.orm.insert(clinics).values({
        id: CLINIC_B,
        name: "عيادة ب",
        slug: "bill-b",
      })
      await tx.orm.insert(patients).values({
        id: PATIENT_B,
        clinicId: CLINIC_B,
        fullName: "مريض ب",
        fullNameNormalized: "مريض ب",
        sex: "unknown",
      })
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
        await sign("bill-owner"),
        await sign("bill-acc"),
        await sign("bill-sec"),
        await sign("bill-doc"),
      ]
    })
    ;[ownerCookie, accCookie, secCookie, docCookie] = cookies as [
      string,
      string,
      string,
      string,
    ]
  })

  afterAll(async () => {
    await testDb.close()
  })

  it("enforces auth, RBAC, Origin, replay 200 vs 201, receipt, and strict void body", async () => {
    const pBase = `/v1/clinics/${CLINIC_A}/patients/${PATIENT_A}`

    const anon = await send(`${pBase}/billing`)
    expect(anon.status).toBe(401)
    expect(anon.headers.get("cache-control")).toBe("no-store")

    const doc = await send(`${pBase}/billing`, { cookie: docCookie })
    expect(doc.status).toBe(403)

    const patSearch = await send(
      `/v1/clinics/${CLINIC_A}/billing/patients?q=${encodeURIComponent("مريض")}`,
      { cookie: secCookie },
    )
    expect(patSearch.status).toBe(200)
    expect(billingPatientListSchema.parse(await patSearch.json()).total).toBe(1)

    // Secretary charge & payment -> 201
    const chargeRes = await send(`${pBase}/charges`, {
      method: "POST",
      cookie: secCookie,
      body: {
        serviceId: SERVICE_A,
        discountPiastres: 1000,
        requestKey: rk(101),
      },
    })
    expect(chargeRes.status).toBe(201)
    const chargeId = ((await chargeRes.json()) as { data: { id: string } }).data
      .id

    const payRes = await send(`${pBase}/payments`, {
      method: "POST",
      cookie: secCookie,
      body: {
        branchId: BRANCH_A,
        chargeId,
        amountPiastres: 2000,
        method: "card",
        requestKey: rk(102),
      },
    })
    expect(payRes.status).toBe(201)
    const paymentId = ((await payRes.json()) as { data: { id: string } }).data
      .id

    // Secretary refund & void -> 403
    expect(
      (
        await send(`${pBase}/payments/${paymentId}/refunds`, {
          method: "POST",
          cookie: secCookie,
          body: { amountPiastres: 2000, reason: "سبب", requestKey: rk(103) },
        })
      ).status,
    ).toBe(403)
    expect(
      (
        await send(`${pBase}/charges/${chargeId}/voids`, {
          method: "POST",
          cookie: secCookie,
          body: { reason: "سبب", requestKey: rk(104) },
        })
      ).status,
    ).toBe(403)

    // Missing Origin -> 403; cross patient -> 404; cross clinic -> 403
    expect(
      (
        await send(`${pBase}/payments/${paymentId}/refunds`, {
          method: "POST",
          cookie: accCookie,
          origin: "https://evil.example.test",
          body: { amountPiastres: 2000, reason: "سبب", requestKey: rk(105) },
        })
      ).status,
    ).toBe(403)
    expect(
      (
        await send(
          `/v1/clinics/${CLINIC_A}/patients/${PATIENT_B}/payments/${paymentId}/refunds`,
          {
            method: "POST",
            cookie: accCookie,
            body: { amountPiastres: 2000, reason: "سبب", requestKey: rk(106) },
          },
        )
      ).status,
    ).toBe(404)
    expect(
      (
        await send(`/v1/clinics/${CLINIC_B}/patients/${PATIENT_B}/billing`, {
          cookie: ownerCookie,
        })
      ).status,
    ).toBe(403)

    // Void while allocated -> 409; void with amountPiastres -> 400
    expect(
      (
        await send(`${pBase}/charges/${chargeId}/voids`, {
          method: "POST",
          cookie: ownerCookie,
          body: { reason: "مربوط", requestKey: rk(107) },
        })
      ).status,
    ).toBe(409)
    expect(
      (
        await send(`${pBase}/charges/${chargeId}/voids`, {
          method: "POST",
          cookie: ownerCookie,
          body: {
            reason: "مبلغ",
            amountPiastres: 8000,
            requestKey: rk(108),
          },
        })
      ).status,
    ).toBe(400)

    // Accountant refunds 2000 -> 201; replay -> 200 same id; receipt shows refundedPiastres 2000
    const refundRes = await send(`${pBase}/payments/${paymentId}/refunds`, {
      method: "POST",
      cookie: accCookie,
      body: { amountPiastres: 2000, reason: "استرداد", requestKey: rk(109) },
    })
    expect(refundRes.status).toBe(201)
    const refundDto = refundDtoSchema.parse(
      ((await refundRes.json()) as { data: unknown }).data,
    )

    const replayRes = await send(`${pBase}/payments/${paymentId}/refunds`, {
      method: "POST",
      cookie: accCookie,
      body: { amountPiastres: 2000, reason: "استرداد", requestKey: rk(109) },
    })
    expect(replayRes.status).toBe(200)
    expect(
      refundDtoSchema.parse(
        ((await replayRes.json()) as { data: unknown }).data,
      ).id,
    ).toBe(refundDto.id)

    const receiptRes = await send(`${pBase}/payments/${paymentId}/receipt`, {
      cookie: accCookie,
    })
    expect(receiptRes.status).toBe(200)
    expect(
      receiptSchema.parse(((await receiptRes.json()) as { data: unknown }).data)
        .payment.refundedPiastres,
    ).toBe(2000)

    // Owner void succeeds (201) after linked net zero
    const voidRes = await send(`${pBase}/charges/${chargeId}/voids`, {
      method: "POST",
      cookie: ownerCookie,
      body: { reason: "إلغاء", requestKey: rk(110) },
    })
    expect(voidRes.status).toBe(201)
    expect(
      voidDtoSchema.parse(((await voidRes.json()) as { data: unknown }).data)
        .amountPiastres,
    ).toBe(8000)

    const ledgerRes = await send(`${pBase}/billing`, { cookie: ownerCookie })
    expect(ledgerRes.status).toBe(200)
    expect(
      ledgerSchema.parse(((await ledgerRes.json()) as { data: unknown }).data)
        .balancePiastres,
    ).toBe(0)
  })
})
