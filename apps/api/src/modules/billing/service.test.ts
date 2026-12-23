import { cashboxSessions } from "@clinic-os/db/schema/billing"
import {
  chargeVoids,
  paymentRefunds,
} from "@clinic-os/db/schema/billing-reversals"
import { branches, clinics } from "@clinic-os/db/schema/locations"
import { patients } from "@clinic-os/db/schema/patients"
import { appointments } from "@clinic-os/db/schema/scheduling"
import { services } from "@clinic-os/db/schema/services"
import { memberships, providers, users } from "@clinic-os/db/schema/staff"
import { createTestDatabase, type TestDatabase } from "@clinic-os/db/test"
import type { Id } from "@clinic-os/shared/base"
import { expectedCash, paymentCreateSchema } from "@clinic-os/shared/billing"
import { normalizePatientName } from "@clinic-os/shared/patients"
import { sql } from "drizzle-orm"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { type TenantContext, withTenant } from "../../lib/tenancy.ts"
import { defaultReceiptNumber } from "./routes.ts"
import {
  type BillingRepo,
  type BillingService,
  createBillingService,
  mapBillingDbError,
} from "./service.ts"

const isPostgresMode =
  process.env.CLINIC_DB_MODE?.trim() === "postgres" ||
  Boolean(process.env.CLINIC_TEST_ADMIN_URL?.trim())

const id = (n: number): Id =>
  `018f0f0f-0000-7000-8000-${n.toString(16).padStart(12, "0")}`
const key = (n: number): Id =>
  `018f0f0f-0000-4000-8000-${n.toString(16).padStart(12, "0")}`

const CLINIC_A = id(0xa001)
const CLINIC_B = id(0xb001)
const OWNER_A = id(0xa101)
const SECRETARY_A = id(0xa102)
const OWNER_B = id(0xb101)
const BRANCH_A1 = id(0xa301)
const BRANCH_A2 = id(0xa302)
const BRANCH_B1 = id(0xb301)
const PROVIDER_A = id(0xa401)
const SERVICE_A = id(0xa501)
const SERVICE_C = id(0xa502)
const SERVICE_B = id(0xb501)
const APPT_A = id(0xa601)
const PATIENT = Array.from({ length: 9 }, (_, index) => id(0xa700 + index + 1))
const PATIENT_B = id(0xb701)
const BOX_OWNER_A1 = id(0xa801)
const BOX_SECRETARY_A1 = id(0xa802)
const BOX_CLOSED_A2 = id(0xa803)
const BOX_REPLAY_A2 = id(0xa804)
const T0 = "2026-01-07T06:00:00.000Z"
const T1 = "2026-01-07T06:30:00.000Z"

const email = (local: string) =>
  `${local}${String.fromCharCode(64)}example.test`

let testDb: TestDatabase
let counter = 0
let receipts = 0

function nextId(): Id {
  counter += 1
  return id(0xc000 + counter)
}

function nextReceipt(): string {
  receipts += 1
  return `R-${receipts.toString().padStart(12, "0")}`
}

function billing(overrides: Partial<BillingRepo> = {}): BillingService {
  return createBillingService({
    clock: () => new Date(T0),
    newId: nextId,
    receiptNumber: nextReceipt,
    repo: overrides,
  })
}

// Map unique violations only after the transaction has rolled back.
function run<Result>(
  clinicId: Id,
  userId: Id,
  work: (scope: TenantContext) => Promise<Result>,
): Promise<Result> {
  return withTenant(testDb.database, clinicId, userId, work).catch(
    (error: unknown) => {
      throw mapBillingDbError(error)
    },
  )
}

const asA = <Result>(work: (scope: TenantContext) => Promise<Result>) =>
  run(CLINIC_A, OWNER_A, work)

async function seed(
  clinicId: Id,
  write: Parameters<typeof testDb.database.transaction>[0],
) {
  await testDb.database.transaction(async (tx) => {
    await tx.setRole("clinic_app")
    await tx.setLocal("app.clinic_id", clinicId)
    await write(tx)
  })
}

async function sum(sql: string, params: unknown[]): Promise<number> {
  const result = await testDb.admin.query<{ total: string }>(sql, params)
  return Number(result.rows[0]?.total ?? 0)
}

function ledger(scope: TenantContext, patientId: Id) {
  return createBillingService({
    clock: () => new Date(T0),
    newId: nextId,
    receiptNumber: nextReceipt,
  }).listLedger(scope, patientId, { page: 1, pageSize: 20 })
}

describe("billing charges, payments, receipts and balances", () => {
  beforeAll(async () => {
    testDb = await createTestDatabase()
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      await tx.orm.insert(users).values([
        { id: OWNER_A, name: "مالك أ", email: email("bill-owner-a") },
        { id: SECRETARY_A, name: "سكرتيرة أ", email: email("bill-sec-a") },
        { id: OWNER_B, name: "مالك ب", email: email("bill-owner-b") },
      ])
    })
    await seed(CLINIC_A, async (tx) => {
      await tx.orm
        .insert(clinics)
        .values({ id: CLINIC_A, name: "عيادة أ", slug: "bill-a" })
      await tx.orm.insert(memberships).values([
        { id: id(0xa201), clinicId: CLINIC_A, userId: OWNER_A, role: "owner" },
        {
          id: id(0xa202),
          clinicId: CLINIC_A,
          userId: SECRETARY_A,
          role: "secretary",
        },
      ])
      await tx.orm.insert(branches).values([
        { id: BRANCH_A1, clinicId: CLINIC_A, name: "فرع أ1" },
        { id: BRANCH_A2, clinicId: CLINIC_A, name: "فرع أ2" },
      ])
      await tx.orm.insert(providers).values({
        id: PROVIDER_A,
        clinicId: CLINIC_A,
        userId: OWNER_A,
        displayName: "طبيب",
      })
      await tx.orm.insert(services).values([
        {
          id: SERVICE_A,
          clinicId: CLINIC_A,
          nameAr: "كشف",
          kind: "consultation",
          durationMin: 30,
          pricePiastres: 10000,
        },
        {
          id: SERVICE_C,
          clinicId: CLINIC_A,
          nameAr: "استشارة",
          kind: "consultation",
          durationMin: 30,
          pricePiastres: 10000,
        },
      ])
      const names = [
        "Ahmed Ali",
        "Ahmad Said",
        "Sara Nabil",
        "Omar Fathy",
        "Mona Adel",
        "Youssef K",
        "Nour H",
        "Karim M",
        "Hala T",
      ]
      await tx.orm.insert(patients).values(
        PATIENT.map((patientId, index) => ({
          id: patientId,
          clinicId: CLINIC_A,
          fullName: names[index] ?? "Patient",
          fullNameNormalized: normalizePatientName(names[index] ?? "Patient"),
          sex: "unknown" as const,
        })),
      )
      await tx.orm.insert(appointments).values({
        id: APPT_A,
        clinicId: CLINIC_A,
        patientId: PATIENT[5] ?? "",
        providerId: PROVIDER_A,
        serviceId: SERVICE_A,
        branchId: BRANCH_A1,
        startsAt: T0,
        endsAt: T1,
        status: "booked",
        source: "phone",
        bookingCode: "APPTBILL0001",
      })
      await tx.orm.insert(cashboxSessions).values([
        {
          id: BOX_OWNER_A1,
          clinicId: CLINIC_A,
          branchId: BRANCH_A1,
          userId: OWNER_A,
          openedAt: T0,
          openingPiastres: 1000,
        },
        {
          id: BOX_SECRETARY_A1,
          clinicId: CLINIC_A,
          branchId: BRANCH_A1,
          userId: SECRETARY_A,
          openedAt: T0,
        },
        {
          id: BOX_REPLAY_A2,
          clinicId: CLINIC_A,
          branchId: BRANCH_A2,
          userId: OWNER_A,
          openedAt: T0,
        },
        {
          id: BOX_CLOSED_A2,
          clinicId: CLINIC_A,
          branchId: BRANCH_A2,
          userId: OWNER_A,
          openedAt: T0,
          closedAt: T1,
          expectedPiastres: 0,
          countedPiastres: 0,
          closedBy: OWNER_A,
        },
      ])
    })
    await seed(CLINIC_B, async (tx) => {
      await tx.orm
        .insert(clinics)
        .values({ id: CLINIC_B, name: "عيادة ب", slug: "bill-b" })
      await tx.orm.insert(memberships).values({
        id: id(0xb201),
        clinicId: CLINIC_B,
        userId: OWNER_B,
        role: "owner",
      })
      await tx.orm
        .insert(branches)
        .values({ id: BRANCH_B1, clinicId: CLINIC_B, name: "فرع ب1" })
      await tx.orm.insert(services).values({
        id: SERVICE_B,
        clinicId: CLINIC_B,
        nameAr: "ب",
        kind: "consultation",
        durationMin: 30,
        pricePiastres: 5000,
      })
      await tx.orm.insert(patients).values({
        id: PATIENT_B,
        clinicId: CLINIC_B,
        fullName: "Bee",
        fullNameNormalized: "bee",
        sex: "unknown",
      })
    })
  })

  afterAll(async () => {
    await testDb.close()
  })

  it("nets the discount from the snapshot price and keeps it after a price change", async () => {
    const charge = await asA((scope) =>
      billing().createCharge(scope, PATIENT[0] ?? "", {
        serviceId: SERVICE_C,
        appointmentId: null,
        discountPiastres: 1000,
        requestKey: key(1),
      }),
    )
    expect(charge).toMatchObject({
      amountPiastres: 10000,
      discountPiastres: 1000,
      netPiastres: 9000,
    })
    await testDb.admin.query(
      "UPDATE services SET price_piastres = 12000 WHERE id = $1",
      [SERVICE_C],
    )
    const replay = await asA((scope) =>
      billing().createCharge(scope, PATIENT[0] ?? "", {
        serviceId: SERVICE_C,
        appointmentId: null,
        discountPiastres: 1000,
        requestKey: key(1),
      }),
    )
    expect(replay.id).toBe(charge.id)
    const view = await asA((scope) => ledger(scope, PATIENT[0] ?? ""))
    expect(view.charges[0]?.amountPiastres).toBe(10000)
    expect(view.balancePiastres).toBe(9000)
  })

  it("settles card payments, refuses overpayment, and treats unapplied money as credit", async () => {
    const p1 = PATIENT[0] ?? ""
    const chargeId = (await asA((s) => ledger(s, p1))).charges[0]?.id ?? null
    const linked = await asA((scope) =>
      billing().createPayment(scope, p1, {
        branchId: BRANCH_A1,
        chargeId,
        amountPiastres: 4000,
        method: "card",
        reference: "ref-1",
        cashboxId: null,
        requestKey: key(2),
      }),
    )
    expect(linked.refundedPiastres).toBe(0)
    expect((await asA((s) => ledger(s, p1))).balancePiastres).toBe(5000)

    await expect(
      asA((scope) =>
        billing().createPayment(scope, p1, {
          branchId: BRANCH_A1,
          chargeId,
          amountPiastres: 5001,
          method: "card",
          reference: null,
          cashboxId: null,
          requestKey: key(3),
        }),
      ),
    ).rejects.toMatchObject({
      code: "CONFLICT",
      details: [{ path: "body.amountPiastres", code: "exceeds_outstanding" }],
    })

    await asA((scope) =>
      billing().createPayment(scope, p1, {
        branchId: BRANCH_A1,
        chargeId: null,
        amountPiastres: 6000,
        method: "card",
        reference: null,
        cashboxId: null,
        requestKey: key(4),
      }),
    )
    expect((await asA((s) => ledger(s, p1))).balancePiastres).toBe(-1000)
  })

  it("counts a refund once against the remaining balance and leaves the payment unchanged", async () => {
    const p1 = PATIENT[0] ?? ""
    const cardPayment = (await asA((s) => ledger(s, p1))).payments.find(
      (row) => row.amountPiastres === 4000,
    )
    if (cardPayment === undefined) throw new Error("card payment missing")
    await seed(CLINIC_A, async (tx) => {
      await tx.orm.insert(paymentRefunds).values({
        id: nextId(),
        clinicId: CLINIC_A,
        patientId: p1,
        paymentId: cardPayment.id,
        amountPiastres: 2000,
        reason: "استرداد",
        createdBy: OWNER_A,
        requestKey: key(5),
      })
    })
    expect((await asA((s) => ledger(s, p1))).balancePiastres).toBe(1000)
    const receipt = await asA((s) =>
      billing().getReceipt(s, p1, cardPayment.id),
    )
    expect(receipt.payment).toMatchObject({
      amountPiastres: 4000,
      refundedPiastres: 2000,
    })
  })

  it("nets a discounted charge to zero when it is voided at its net amount", async () => {
    const p2 = PATIENT[1] ?? ""
    await asA((scope) =>
      billing().createCharge(scope, p2, {
        serviceId: SERVICE_A,
        appointmentId: null,
        discountPiastres: 1000,
        requestKey: key(6),
      }),
    )
    const charge = (await asA((s) => ledger(s, p2))).charges[0]
    if (charge === undefined) throw new Error("charge missing")
    expect((await asA((s) => ledger(s, p2))).balancePiastres).toBe(9000)
    await seed(CLINIC_A, async (tx) => {
      await tx.orm.insert(chargeVoids).values({
        id: nextId(),
        clinicId: CLINIC_A,
        patientId: p2,
        chargeId: charge.id,
        amountPiastres: charge.netPiastres,
        reason: "خطأ",
        createdBy: OWNER_A,
        requestKey: key(7),
      })
    })
    expect((await asA((s) => ledger(s, p2))).balancePiastres).toBe(0)
  })

  it("balances a paid, voided and refunded charge to zero at each step", async () => {
    const p3 = PATIENT[2] ?? ""
    await asA((scope) =>
      billing().createCharge(scope, p3, {
        serviceId: SERVICE_A,
        appointmentId: null,
        discountPiastres: 1000,
        requestKey: key(8),
      }),
    )
    const charge = (await asA((s) => ledger(s, p3))).charges[0]
    if (charge === undefined) throw new Error("charge missing")
    const paid = await asA((scope) =>
      billing().createPayment(scope, p3, {
        branchId: BRANCH_A1,
        chargeId: charge.id,
        amountPiastres: 9000,
        method: "transfer",
        reference: null,
        cashboxId: null,
        requestKey: key(9),
      }),
    )
    expect((await asA((s) => ledger(s, p3))).balancePiastres).toBe(0)
    await seed(CLINIC_A, async (tx) => {
      await tx.orm.insert(paymentRefunds).values({
        id: nextId(),
        clinicId: CLINIC_A,
        patientId: p3,
        paymentId: paid.id,
        amountPiastres: 9000,
        reason: "استرداد كامل",
        createdBy: OWNER_A,
        requestKey: key(10),
      })
    })
    expect((await asA((s) => ledger(s, p3))).balancePiastres).toBe(9000)
    await seed(CLINIC_A, async (tx) => {
      await tx.orm.insert(chargeVoids).values({
        id: nextId(),
        clinicId: CLINIC_A,
        patientId: p3,
        chargeId: charge.id,
        amountPiastres: charge.netPiastres,
        reason: "إلغاء",
        createdBy: OWNER_A,
        requestKey: key(11),
      })
    })
    expect((await asA((s) => ledger(s, p3))).balancePiastres).toBe(0)
  })

  it("enforces cash box ownership, state and branch, and sums cash into expected cash", async () => {
    const p4 = PATIENT[3] ?? ""
    const cashInput = (boxId: Id, branchId: Id, requestKey: Id) => ({
      branchId,
      chargeId: null,
      amountPiastres: 300,
      method: "cash" as const,
      reference: null,
      cashboxId: boxId,
      requestKey,
    })
    await expect(
      asA((scope) =>
        billing().createPayment(
          scope,
          p4,
          cashInput(BOX_SECRETARY_A1, BRANCH_A1, key(12)),
        ),
      ),
    ).rejects.toMatchObject({ code: "FORBIDDEN" })
    await expect(
      asA((scope) =>
        billing().createPayment(
          scope,
          p4,
          cashInput(BOX_CLOSED_A2, BRANCH_A2, key(13)),
        ),
      ),
    ).rejects.toMatchObject({ code: "CONFLICT" })
    await expect(
      asA((scope) =>
        billing().createPayment(
          scope,
          p4,
          cashInput(BOX_OWNER_A1, BRANCH_A2, key(14)),
        ),
      ),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" })
    await asA((scope) =>
      billing().createPayment(
        scope,
        p4,
        cashInput(BOX_OWNER_A1, BRANCH_A1, key(15)),
      ),
    )
    const cash = await sum(
      "SELECT COALESCE(SUM(amount_piastres), 0)::text AS total FROM payments WHERE cashbox_session_id = $1",
      [BOX_OWNER_A1],
    )
    expect(
      expectedCash({
        openingPiastres: 1000,
        cashPaymentPiastres: cash,
        cashRefundPiastres: 0,
        expensePiastres: 0,
      }),
    ).toBe(1300)
  })

  it("rejects instapay without a branch, or with a branch outside the clinic", async () => {
    const parsed = paymentCreateSchema.safeParse({
      amountPiastres: 100,
      method: "instapay",
      requestKey: key(16),
    })
    expect(parsed.success).toBe(false)
    await expect(
      asA((scope) =>
        billing().createPayment(scope, PATIENT[3] ?? "", {
          branchId: BRANCH_B1,
          chargeId: null,
          amountPiastres: 100,
          method: "instapay",
          reference: null,
          cashboxId: null,
          requestKey: key(17),
        }),
      ),
    ).rejects.toMatchObject({ code: "NOT_FOUND" })
  })

  it("builds receipts with the linked service name, a synthetic number, and the patient tuple", async () => {
    const p1 = PATIENT[0] ?? ""
    const view = await asA((s) => ledger(s, p1))
    const cardPayment = view.payments.find((row) => row.amountPiastres === 4000)
    const unapplied = view.payments.find(
      (row) => row.chargeId === null && row.amountPiastres === 6000,
    )
    if (cardPayment === undefined || unapplied === undefined)
      throw new Error("payments missing")
    const linked = await asA((s) => billing().getReceipt(s, p1, cardPayment.id))
    expect(linked.serviceNameAr).toBe("استشارة")
    expect(linked.payment.receiptNo).toMatch(/^R-[0-9A-Z]{12}$/)
    const loose = await asA((s) => billing().getReceipt(s, p1, unapplied.id))
    expect(loose.serviceNameAr).toBeNull()
    await expect(
      asA((s) => billing().getReceipt(s, PATIENT[1] ?? "", cardPayment.id)),
    ).rejects.toMatchObject({
      code: "NOT_FOUND",
    })
  })

  it("replays by key without new rows and conflicts on changed payloads or cross-patient keys", async () => {
    const p5 = PATIENT[4] ?? ""
    const first = await asA((scope) =>
      billing().createPayment(scope, p5, {
        branchId: BRANCH_A2,
        chargeId: null,
        amountPiastres: 700,
        method: "wallet",
        reference: "w",
        cashboxId: null,
        requestKey: key(20),
      }),
    )
    const replay = await asA((scope) =>
      billing().createPayment(scope, p5, {
        branchId: BRANCH_A2,
        chargeId: null,
        amountPiastres: 700,
        method: "wallet",
        reference: "w",
        cashboxId: null,
        requestKey: key(20),
      }),
    )
    expect(replay.id).toBe(first.id)
    const rows = await testDb.admin.query<{ n: string }>(
      "SELECT count(*)::text AS n FROM audit_log WHERE entity_id = $1 AND entity = 'payment'",
      [first.id],
    )
    expect(rows.rows[0]?.n).toBe("1")
    await expect(
      asA((scope) =>
        billing().createPayment(scope, p5, {
          branchId: BRANCH_A2,
          chargeId: null,
          amountPiastres: 800,
          method: "wallet",
          reference: "w",
          cashboxId: null,
          requestKey: key(20),
        }),
      ),
    ).rejects.toMatchObject({ code: "CONFLICT" })
    await expect(
      asA((scope) =>
        billing().createPayment(scope, PATIENT[6] ?? "", {
          branchId: BRANCH_A2,
          chargeId: null,
          amountPiastres: 700,
          method: "wallet",
          reference: "w",
          cashboxId: null,
          requestKey: key(20),
        }),
      ),
    ).rejects.toMatchObject({ code: "CONFLICT" })
  })

  it("replays a charge after it is voided and a cash payment after its box closes", async () => {
    const p2 = PATIENT[1] ?? ""
    const again = await asA((scope) =>
      billing().createCharge(scope, p2, {
        serviceId: SERVICE_A,
        appointmentId: null,
        discountPiastres: 1000,
        requestKey: key(6),
      }),
    )
    expect(again.voided).toBe(true)
    const cash = await asA((scope) =>
      billing().createPayment(scope, PATIENT[7] ?? "", {
        branchId: BRANCH_A2,
        chargeId: null,
        amountPiastres: 200,
        method: "cash",
        reference: null,
        cashboxId: BOX_REPLAY_A2,
        requestKey: key(21),
      }),
    )
    await testDb.admin.query(
      "UPDATE cashbox_sessions SET closed_at = $2, expected_piastres = 0, counted_piastres = 0, closed_by = $3 WHERE id = $1",
      [BOX_REPLAY_A2, T1, OWNER_A],
    )
    const replay = await asA((scope) =>
      billing().createPayment(scope, PATIENT[7] ?? "", {
        branchId: BRANCH_A2,
        chargeId: null,
        amountPiastres: 200,
        method: "cash",
        reference: null,
        cashboxId: BOX_REPLAY_A2,
        requestKey: key(21),
      }),
    )
    expect(replay.id).toBe(cash.id)
  })

  it("keeps the duplicate appointment pair and the appointment branch enforced", async () => {
    const p6 = PATIENT[5] ?? ""
    const charge = await asA((scope) =>
      billing().createCharge(scope, p6, {
        serviceId: SERVICE_A,
        appointmentId: APPT_A,
        discountPiastres: 0,
        requestKey: key(22),
      }),
    )
    await expect(
      asA((scope) =>
        billing().createCharge(scope, p6, {
          serviceId: SERVICE_A,
          appointmentId: APPT_A,
          discountPiastres: 0,
          requestKey: key(23),
        }),
      ),
    ).rejects.toMatchObject({ code: "CONFLICT" })
    await expect(
      asA((scope) =>
        billing().createPayment(scope, p6, {
          branchId: BRANCH_A2,
          chargeId: charge.id,
          amountPiastres: 100,
          method: "transfer",
          reference: null,
          cashboxId: null,
          requestKey: key(24),
        }),
      ),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" })
  })

  it("rolls back ledger and cash rows when the audit write fails", async () => {
    const p8 = PATIENT[7] ?? ""
    const failing = billing({
      insertAudit: async () => {
        throw new Error("audit unavailable")
      },
    })
    await expect(
      asA((scope) =>
        failing.createCharge(scope, PATIENT[8] ?? "", {
          serviceId: SERVICE_A,
          appointmentId: null,
          discountPiastres: 0,
          requestKey: key(25),
        }),
      ),
    ).rejects.toThrow("audit unavailable")
    expect(
      (await asA((s) => ledger(s, PATIENT[8] ?? ""))).charges,
    ).toHaveLength(0)
    const before = await sum(
      "SELECT COALESCE(SUM(amount_piastres), 0)::text AS total FROM payments WHERE cashbox_session_id = $1",
      [BOX_OWNER_A1],
    )
    await expect(
      asA((scope) =>
        failing.createPayment(scope, p8, {
          branchId: BRANCH_A1,
          chargeId: null,
          amountPiastres: 300,
          method: "cash",
          reference: null,
          cashboxId: BOX_OWNER_A1,
          requestKey: key(26),
        }),
      ),
    ).rejects.toThrow("audit unavailable")
    const after = await sum(
      "SELECT COALESCE(SUM(amount_piastres), 0)::text AS total FROM payments WHERE cashbox_session_id = $1",
      [BOX_OWNER_A1],
    )
    expect(after).toBe(before)
  })

  it("searches patients by normalized prefix with only id and name, inside one clinic", async () => {
    const found = await asA((scope) =>
      billing().searchPatients(scope, { q: "  AHM ", page: 1, pageSize: 20 }),
    )
    expect(found.total).toBe(2)
    for (const row of found.data)
      expect(Object.keys(row).sort()).toEqual(["fullName", "id"])
    const other = await run(CLINIC_B, OWNER_B, (scope) =>
      billing().searchPatients(scope, { q: "ahm", page: 1, pageSize: 20 }),
    )
    expect(other.total).toBe(0)
  })

  it("keeps clinic B out of clinic A records and services", async () => {
    await expect(
      run(CLINIC_B, OWNER_B, (scope) => ledger(scope, PATIENT[0] ?? "")),
    ).rejects.toMatchObject({ code: "NOT_FOUND" })
    await expect(
      run(CLINIC_B, OWNER_B, (scope) =>
        billing().createCharge(scope, PATIENT_B, {
          serviceId: SERVICE_A,
          appointmentId: null,
          discountPiastres: 0,
          requestKey: key(27),
        }),
      ),
    ).rejects.toMatchObject({ code: "NOT_FOUND" })
    const rows = await testDb.admin.query<{ n: string }>(
      "SELECT count(*)::text AS n FROM charges WHERE clinic_id = $1 AND patient_id = $2",
      [CLINIC_A, PATIENT_B],
    )
    expect(rows.rows[0]?.n).toBe("0")
  })

  it.skipIf(!isPostgresMode)(
    "serializes competing charges and payments on separate PIDs (postgres CI only)",
    async () => {
      const p9 = PATIENT[8] ?? ""
      await seed(CLINIC_A, async (tx) => {
        await tx.orm.insert(appointments).values({
          id: id(0xa602),
          clinicId: CLINIC_A,
          patientId: p9,
          providerId: PROVIDER_A,
          serviceId: SERVICE_A,
          branchId: BRANCH_A1,
          startsAt: "2026-01-08T07:00:00.000Z",
          endsAt: "2026-01-08T07:30:00.000Z",
          status: "booked",
          source: "phone",
          bookingCode: "APPTBILL0002",
        })
      })
      // Both scopes reach the barrier on distinct PIDs before taking the patient lock.
      const pids: number[] = []
      const runRace = (
        works: Array<(scope: TenantContext) => Promise<unknown>>,
      ) => {
        let arrived = 0
        let open = () => {}
        const ready = new Promise<void>((resolve) => {
          open = resolve
        })
        return Promise.allSettled(
          works.map((work) =>
            asA(async (scope) => {
              const [row] = await scope.orm.execute(
                sql`SELECT pg_backend_pid() AS pid`,
              )
              pids.push(Number((row as { pid?: unknown } | undefined)?.pid))
              arrived += 1
              if (arrived === works.length) open()
              await ready
              return work(scope)
            }),
          ),
        )
      }
      const chargeRace = await runRace([
        (scope) =>
          billing().createCharge(scope, p9, {
            serviceId: SERVICE_A,
            appointmentId: id(0xa602),
            discountPiastres: 0,
            requestKey: key(30),
          }),
        (scope) =>
          billing().createCharge(scope, p9, {
            serviceId: SERVICE_A,
            appointmentId: id(0xa602),
            discountPiastres: 0,
            requestKey: key(31),
          }),
      ])
      const chargeWins = chargeRace.filter((r) => r.status === "fulfilled")
      const chargeLoses = chargeRace.filter((r) => r.status === "rejected")
      expect(chargeWins).toHaveLength(1)
      expect(chargeLoses).toHaveLength(1)
      expect(
        chargeLoses[0]?.status === "rejected"
          ? chargeLoses[0].reason
          : undefined,
      ).toMatchObject({ code: "CONFLICT" })
      expect(new Set(pids).size).toBe(2)

      // Two 6000 card payments race for the 10000 remaining on one charge.
      const winner = chargeWins[0]
      const winnerChargeId =
        winner?.status === "fulfilled"
          ? (winner.value as { id: Id }).id
          : id(0xffff)
      pids.length = 0
      const payments = await runRace(
        [key(32), key(33)].map(
          (requestKey) => (scope: TenantContext) =>
            billing().createPayment(scope, p9, {
              branchId: BRANCH_A1,
              chargeId: winnerChargeId,
              amountPiastres: 6000,
              method: "card",
              reference: "race-ref",
              cashboxId: null,
              requestKey,
            }),
        ),
      )
      expect(payments.filter((r) => r.status === "fulfilled")).toHaveLength(1)
      expect(payments.filter((r) => r.status === "rejected")).toHaveLength(1)
      expect(new Set(pids).size).toBe(2)
      expect((await asA((s) => ledger(s, p9))).balancePiastres).toBe(4000)
    },
  )

  it("generates R- plus 12 uppercase alphanumerics, retries receipt collisions without duplicate rows, and replays same receipt", async () => {
    for (let i = 0; i < 20; i += 1) {
      expect(defaultReceiptNumber()).toMatch(/^R-[0-9A-Z]{12}$/)
    }

    const r1 = "R-0000000000A1"
    const r2 = "R-0000000000A2"
    const queue = [r1, r1, r2]
    const svc = createBillingService({
      clock: () => new Date(T0),
      newId: nextId,
      receiptNumber: () => {
        const next = queue.shift()
        if (next === undefined) throw new Error("Exhausted test receipt queue")
        return next
      },
    })

    const p1 = PATIENT[0] ?? ""
    const first = await asA((s) =>
      svc.createPayment(s, p1, {
        branchId: BRANCH_A1,
        chargeId: null,
        amountPiastres: 500,
        method: "card",
        reference: null,
        cashboxId: null,
        requestKey: key(41),
      }),
    )
    expect(first.receiptNo).toBe(r1)

    const second = await asA((s) =>
      svc.createPayment(s, p1, {
        branchId: BRANCH_A1,
        chargeId: null,
        amountPiastres: 700,
        method: "card",
        reference: null,
        cashboxId: null,
        requestKey: key(42),
      }),
    )
    expect(second.receiptNo).toBe(r2)

    const paymentCount = await sum(
      "SELECT COUNT(*)::text AS total FROM payments WHERE clinic_id = $1 AND id = $2",
      [CLINIC_A, second.id],
    )
    const auditCount = await sum(
      "SELECT COUNT(*)::text AS total FROM audit_log WHERE clinic_id = $1 AND entity = 'payment' AND entity_id = $2",
      [CLINIC_A, second.id],
    )
    expect(paymentCount).toBe(1)
    expect(auditCount).toBe(1)

    const replay = await asA((s) =>
      svc.createPayment(s, p1, {
        branchId: BRANCH_A1,
        chargeId: null,
        amountPiastres: 700,
        method: "card",
        reference: null,
        cashboxId: null,
        requestKey: key(42),
      }),
    )
    expect(replay.id).toBe(second.id)
    expect(replay.receiptNo).toBe(r2)
  })
})
