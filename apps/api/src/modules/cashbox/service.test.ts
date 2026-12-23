import { randomUUID } from "node:crypto"
import { payments } from "@clinic-os/db/schema/billing"
import { paymentRefunds } from "@clinic-os/db/schema/billing-reversals"
import { branches, clinics } from "@clinic-os/db/schema/locations"
import { patients } from "@clinic-os/db/schema/patients"
import { memberships, users } from "@clinic-os/db/schema/staff"
import { createTestDatabase, type TestDatabase } from "@clinic-os/db/test"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { AppError } from "../../lib/http.ts"
import { type TenantContext, withTenant } from "../../lib/tenancy.ts"
import {
  branchFlowTotals,
  closeDrawer,
  findActiveBranch,
  findExpenseByKey,
  findOwnOpenDrawer,
  insertDrawer,
  insertExpense,
  lockDrawer,
  nonCashPaymentTotals,
  nonCashRefundTotals,
  reportDrawers,
  sumDrawerFlows,
} from "./repo.ts"
import { createCashboxService } from "./service.ts"

const CLINIC_A = "018f0f0f-0000-7000-8000-00000000a001"
const CLINIC_B = "018f0f0f-0000-7000-8000-00000000a002"
const OWNER_A = "018f0f0f-0000-7000-8000-00000000a101"
const SEC_A = "018f0f0f-0000-7000-8000-00000000a102"
const SEC2_A = "018f0f0f-0000-7000-8000-00000000a103"
const ACC_A = "018f0f0f-0000-7000-8000-00000000a104"
const DOC_A = "018f0f0f-0000-7000-8000-00000000a105"
const OWNER_B = "018f0f0f-0000-7000-8000-00000000a106"

const BR_A1 = "018f0f0f-0000-7000-8000-00000000a201"
const BR_A2 = "018f0f0f-0000-7000-8000-00000000a202"
const BR_A4 = "018f0f0f-0000-7000-8000-00000000a203"
const BR_A_DELETED = "018f0f0f-0000-7000-8000-00000000a204"
const BR_B1 = "018f0f0f-0000-7000-8000-00000000a205"

const PATIENT_A = "018f0f0f-0000-7000-8000-00000000a301"

const email = (local: string) =>
  `${local}${String.fromCharCode(64)}example.test`

function makeIdGenerator(prefixHex: string): () => string {
  let counter = 1
  return () => {
    const suffix = counter.toString(16).padStart(4, "0")
    counter += 1
    return `018f0f0f-0000-7000-8000-${prefixHex}${suffix}`
  }
}

const FIXED_IDS = makeIdGenerator("0000f000")

function expectAppError(code: string, status: number) {
  return { code, status }
}

// Names the reason a settled call was rejected, so a failing run shows the
// AppError code or the database error behind it.
function describeRejection(reason: unknown): string {
  if (reason instanceof AppError) {
    return `AppError code=${reason.code} status=${reason.status} messageKey=${reason.messageKey}`
  }
  if (reason instanceof Error) {
    const cause =
      "cause" in reason && reason.cause instanceof Error
        ? reason.cause
        : undefined
    const causeCode =
      cause !== undefined && "code" in cause ? String(cause.code) : "none"
    const causeMessage = cause?.message ?? "none"
    return `${reason.name}: ${reason.message} (db code=${causeCode}, db message=${causeMessage})`
  }
  return `non-error rejection: ${String(reason)}`
}

describe("cashbox service", () => {
  let testDb: TestDatabase

  beforeAll(async () => {
    testDb = await createTestDatabase()

    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      await tx.orm.insert(users).values([
        { id: OWNER_A, name: "مالك أ", email: email("cash-owner-a") },
        { id: SEC_A, name: "سكرتيرة أ", email: email("cash-sec-a") },
        { id: SEC2_A, name: "سكرتيرة أ2", email: email("cash-sec2-a") },
        { id: ACC_A, name: "محاسب أ", email: email("cash-acc-a") },
        { id: DOC_A, name: "طبيب أ", email: email("cash-doc-a") },
        { id: OWNER_B, name: "مالك ب", email: email("cash-owner-b") },
      ])
    })

    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_A)
      await tx.orm.insert(clinics).values({
        id: CLINIC_A,
        name: "عيادة الصندوق أ",
        slug: "cash-demo-a",
      })
      await tx.orm.insert(memberships).values([
        {
          id: "018f0f0f-0000-7000-8000-00000000a401",
          clinicId: CLINIC_A,
          userId: OWNER_A,
          role: "owner",
        },
        {
          id: "018f0f0f-0000-7000-8000-00000000a402",
          clinicId: CLINIC_A,
          userId: SEC_A,
          role: "secretary",
        },
        {
          id: "018f0f0f-0000-7000-8000-00000000a403",
          clinicId: CLINIC_A,
          userId: SEC2_A,
          role: "secretary",
        },
        {
          id: "018f0f0f-0000-7000-8000-00000000a404",
          clinicId: CLINIC_A,
          userId: ACC_A,
          role: "accountant",
        },
        {
          id: "018f0f0f-0000-7000-8000-00000000a405",
          clinicId: CLINIC_A,
          userId: DOC_A,
          role: "doctor",
        },
      ])
      await tx.orm.insert(branches).values([
        { id: BR_A1, clinicId: CLINIC_A, name: "فرع أ1" },
        { id: BR_A2, clinicId: CLINIC_A, name: "فرع أ2" },
        { id: BR_A4, clinicId: CLINIC_A, name: "فرع أ4" },
        {
          id: BR_A_DELETED,
          clinicId: CLINIC_A,
          name: "فرع محذوف",
          deletedAt: "2026-01-01T00:00:00.000Z",
        },
      ])
      await tx.orm.insert(patients).values({
        id: PATIENT_A,
        clinicId: CLINIC_A,
        fullName: "مريض الصندوق",
        fullNameNormalized: "مريض الصندوق",
        sex: "unknown",
      })
    })

    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_B)
      await tx.orm.insert(clinics).values({
        id: CLINIC_B,
        name: "عيادة الصندوق ب",
        slug: "cash-demo-b",
      })
      await tx.orm.insert(memberships).values({
        id: "018f0f0f-0000-7000-8000-00000000a406",
        clinicId: CLINIC_B,
        userId: OWNER_B,
        role: "owner",
      })
      await tx.orm.insert(branches).values({
        id: BR_B1,
        clinicId: CLINIC_B,
        name: "فرع ب1",
      })
    })
  })

  afterAll(async () => {
    await testDb?.close()
  })

  const ctxA = (userId: string) => ({ clinicId: CLINIC_A, userId })

  async function run<Result>(
    actor: { clinicId: string; userId: string },
    fn: (scope: TenantContext) => Promise<Result>,
  ): Promise<Result> {
    return withTenant(testDb.database, actor.clinicId, actor.userId, fn)
  }

  function makeService(options: {
    clock: () => Date
    repo?: Parameters<typeof createCashboxService>[0]["repo"]
  }) {
    return createCashboxService({
      clock: options.clock,
      newId: FIXED_IDS,
      repo: options.repo,
    })
  }

  async function auditRows(entityId: string, action: string) {
    const result = await testDb.admin.query<{
      diff_json: Record<string, unknown>
    }>(
      "SELECT diff_json FROM audit_log WHERE entity_id = $1 AND action = $2 ORDER BY created_at",
      [entityId, action],
    )
    return result.rows
  }

  // Shared setup keeps time explicit: each step gets its own instant.
  let rollbackDrawerId = ""
  let now = new Date("2026-02-10T09:00:00.000Z")
  const svc = makeService({ clock: () => now })

  it("opens one drawer per actor and branch, rejecting duplicates and foreign or deleted branches", async () => {
    const opened = await run(ctxA(SEC_A), (scope) =>
      svc.open(scope, { branchId: BR_A2, openingPiastres: 10000 }),
    )
    expect(opened).toEqual({
      id: opened.id,
      branchId: BR_A2,
      userId: SEC_A,
      closedBy: null,
      openedAt: "2026-02-10T09:00:00.000Z",
      closedAt: null,
      openingPiastres: 10000,
      expectedPiastres: 10000,
      countedPiastres: null,
      differencePiastres: null,
    })

    await expect(
      run(ctxA(SEC_A), (scope) =>
        svc.open(scope, { branchId: BR_A2, openingPiastres: 5 }),
      ),
    ).rejects.toMatchObject(expectAppError("CONFLICT", 409))
    await expect(
      run(ctxA(SEC_A), (scope) =>
        svc.open(scope, { branchId: BR_A_DELETED, openingPiastres: 5 }),
      ),
    ).rejects.toMatchObject(expectAppError("NOT_FOUND", 404))
    await expect(
      run(ctxA(SEC_A), (scope) =>
        svc.open(scope, { branchId: BR_B1, openingPiastres: 5 }),
      ),
    ).rejects.toMatchObject(expectAppError("NOT_FOUND", 404))

    const rows = await auditRows(opened.id, "create")
    expect(rows).toEqual([{ diff_json: { amountPiastres: 10000 } }])
  })

  it("adds expenses under the drawer lock, replays exact keys, and enforces the available cash", async () => {
    const drawer = await run(ctxA(SEC_A), (scope) =>
      findOwnOpenDrawer(scope, BR_A2),
    )
    const drawerId = drawer?.id ?? ""
    const key = randomUUID()

    const created = await run(ctxA(SEC_A), (scope) =>
      svc.addExpense(scope, drawerId, {
        category: "supplies",
        amountPiastres: 1000,
        note: null,
        requestKey: key,
      }),
    )
    expect(created.created).toBe(true)
    expect(created.expense.amountPiastres).toBe(1000)

    const replay = await run(ctxA(SEC_A), (scope) =>
      svc.addExpense(scope, drawerId, {
        category: "supplies",
        amountPiastres: 1000,
        note: null,
        requestKey: key,
      }),
    )
    expect(replay).toEqual({ expense: created.expense, created: false })

    await expect(
      run(ctxA(SEC_A), (scope) =>
        svc.addExpense(scope, drawerId, {
          category: "supplies",
          amountPiastres: 1001,
          note: null,
          requestKey: key,
        }),
      ),
    ).rejects.toMatchObject(expectAppError("CONFLICT", 409))

    await expect(
      run(ctxA(SEC_A), (scope) =>
        svc.addExpense(scope, drawerId, {
          category: "other",
          amountPiastres: 9001,
          note: null,
          requestKey: randomUUID(),
        }),
      ),
    ).rejects.toMatchObject(expectAppError("CONFLICT", 409))

    await expect(
      run(ctxA(SEC2_A), (scope) =>
        svc.addExpense(scope, drawerId, {
          category: "other",
          amountPiastres: 1,
          note: null,
          requestKey: randomUUID(),
        }),
      ),
    ).rejects.toMatchObject(expectAppError("FORBIDDEN", 403))

    await expect(
      run(ctxA(OWNER_A), (scope) =>
        svc.addExpense(scope, drawerId, {
          category: "other",
          amountPiastres: 1,
          note: null,
          requestKey: randomUUID(),
        }),
      ),
    ).rejects.toMatchObject(expectAppError("FORBIDDEN", 403))

    // A drawer of clinic B is not visible from clinic A.
    const foreign = await run(
      { clinicId: CLINIC_B, userId: OWNER_B },
      (scope) => svc.open(scope, { branchId: BR_B1, openingPiastres: 500 }),
    )
    await expect(
      run(ctxA(SEC_A), (scope) =>
        svc.addExpense(scope, foreign.id, {
          category: "other",
          amountPiastres: 1,
          note: null,
          requestKey: randomUUID(),
        }),
      ),
    ).rejects.toMatchObject(expectAppError("NOT_FOUND", 404))

    const current = await run(ctxA(SEC_A), (scope) => svc.current(scope, BR_A2))
    expect(current?.expectedPiastres).toBe(9000)
    expect(await auditRows(created.expense.id, "create")).toEqual([
      { diff_json: { kind: "supplies", amountPiastres: 1000 } },
    ])
  })

  it("closes once: a repeat with the same count is unchanged, a different count conflicts, and only the owner may close others' drawers", async () => {
    const drawer = await run(ctxA(SEC_A), (scope) =>
      findOwnOpenDrawer(scope, BR_A2),
    )
    const drawerId = drawer?.id ?? ""

    await expect(
      run(ctxA(ACC_A), (scope) =>
        svc.close(scope, drawerId, { countedPiastres: 8900 }),
      ),
    ).rejects.toMatchObject(expectAppError("FORBIDDEN", 403))

    now = new Date("2026-02-10T12:00:00.000Z")
    const closed = await run(ctxA(SEC_A), (scope) =>
      svc.close(scope, drawerId, { countedPiastres: 8900 }),
    )
    expect(closed.created).toBe(true)
    expect(closed.cashbox).toMatchObject({
      closedBy: SEC_A,
      closedAt: "2026-02-10T12:00:00.000Z",
      expectedPiastres: 9000,
      countedPiastres: 8900,
      differencePiastres: -100,
    })

    const repeat = await run(ctxA(SEC_A), (scope) =>
      svc.close(scope, drawerId, { countedPiastres: 8900 }),
    )
    expect(repeat).toEqual({ cashbox: closed.cashbox, created: false })

    await expect(
      run(ctxA(SEC_A), (scope) =>
        svc.close(scope, drawerId, { countedPiastres: 9000 }),
      ),
    ).rejects.toMatchObject(expectAppError("CONFLICT", 409))

    // Closed drawers accept no new expense, but the exact replay still works.
    await expect(
      run(ctxA(SEC_A), (scope) =>
        svc.addExpense(scope, drawerId, {
          category: "other",
          amountPiastres: 1,
          note: null,
          requestKey: randomUUID(),
        }),
      ),
    ).rejects.toMatchObject(expectAppError("CONFLICT", 409))

    const close = await auditRows(drawerId, "update")
    expect(close).toEqual([
      { diff_json: { amountPiastres: 8900, differencePiastres: -100 } },
    ])

    // An owner reconciles a drawer its employee left open.
    now = new Date("2026-02-10T13:00:00.000Z")
    const sec2Drawer = await run(ctxA(SEC2_A), (scope) =>
      svc.open(scope, { branchId: BR_A2, openingPiastres: 5000 }),
    )
    const ownerClosed = await run(ctxA(OWNER_A), (scope) =>
      svc.close(scope, sec2Drawer.id, { countedPiastres: 5000 }),
    )
    expect(ownerClosed.created).toBe(true)
    expect(ownerClosed.cashbox.closedBy).toBe(OWNER_A)
    expect(await auditRows(sec2Drawer.id, "update")).toHaveLength(1)
  })

  it("rolls the close back when the audit write fails", async () => {
    now = new Date("2026-02-11T09:00:00.000Z")
    const open = await run(ctxA(SEC_A), (scope) =>
      svc.open(scope, { branchId: BR_A2, openingPiastres: 3000 }),
    )
    rollbackDrawerId = open.id
    const failing = makeService({
      clock: () => now,
      repo: {
        findActiveBranch,
        findOwnOpenDrawer,
        lockDrawer,
        insertDrawer,
        sumDrawerFlows,
        closeDrawer,
        findExpenseByKey,
        insertExpense,
        insertCashboxAudit: async () => {
          throw new Error("forced audit failure")
        },
        branchFlowTotals,
        nonCashPaymentTotals,
        nonCashRefundTotals,
        reportDrawers,
      },
    })

    await expect(
      run(ctxA(SEC_A), (scope) =>
        failing.close(scope, open.id, { countedPiastres: 3000 }),
      ),
    ).rejects.toThrow("forced audit failure")

    const stillOpen = await testDb.admin.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM cashbox_sessions WHERE id = $1 AND closed_at IS NULL",
      [open.id],
    )
    expect(Number(stillOpen.rows[0]?.n)).toBe(1)
  })

  it("reports a Cairo day with flows, non-cash rows, drawers and exclusive bounds", async () => {
    const insertPayment = async (row: {
      id: string
      branchId: string
      method: "cash" | "card"
      amount: number
      createdAt: string
      cashboxId?: string
      receivedBy?: string
      receiptNo: string
    }) => {
      await testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(payments).values({
          id: row.id,
          clinicId: CLINIC_A,
          patientId: PATIENT_A,
          branchId: row.branchId,
          chargeId: null,
          cashboxSessionId: row.cashboxId ?? null,
          amountPiastres: row.amount,
          method: row.method,
          reference: null,
          receivedBy: row.receivedBy ?? null,
          receiptNo: row.receiptNo,
          requestKey: null,
          createdAt: row.createdAt,
        })
      })
    }
    const insertRefund = async (row: {
      paymentId: string
      cashboxId?: string
      amount: number
      createdAt: string
    }) => {
      await testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(paymentRefunds).values({
          id: FIXED_IDS(),
          clinicId: CLINIC_A,
          patientId: PATIENT_A,
          paymentId: row.paymentId,
          cashboxSessionId: row.cashboxId ?? null,
          amountPiastres: row.amount,
          reason: "استرداد",
          createdBy: SEC_A,
          requestKey: randomUUID(),
          createdAt: row.createdAt,
        })
      })
    }

    // Branch A1 on Cairo 7 January (22:00Z 6 Jan to 22:00Z 7 Jan).
    now = new Date("2026-01-07T09:00:00.000Z")
    const d1 = await run(ctxA(SEC_A), (scope) =>
      svc.open(scope, { branchId: BR_A1, openingPiastres: 10000 }),
    )
    const cashAtStart = FIXED_IDS()
    await insertPayment({
      id: cashAtStart,
      branchId: BR_A1,
      method: "cash",
      amount: 1000,
      createdAt: "2026-01-06T22:00:00.000Z",
      cashboxId: d1.id,
      receivedBy: SEC_A,
      receiptNo: "R-J7-001",
    })
    const cashLater = FIXED_IDS()
    await insertPayment({
      id: cashLater,
      branchId: BR_A1,
      method: "cash",
      amount: 6000,
      createdAt: "2026-01-07T10:00:00.000Z",
      cashboxId: d1.id,
      receivedBy: SEC_A,
      receiptNo: "R-J7-002",
    })
    await insertRefund({
      paymentId: cashLater,
      cashboxId: d1.id,
      amount: 2000,
      createdAt: "2026-01-07T11:00:00.000Z",
    })
    const card = FIXED_IDS()
    await insertPayment({
      id: card,
      branchId: BR_A1,
      method: "card",
      amount: 8000,
      createdAt: "2026-01-07T10:30:00.000Z",
      receiptNo: "R-J7-003",
    })
    await insertRefund({
      paymentId: card,
      amount: 500,
      createdAt: "2026-01-07T11:30:00.000Z",
    })
    // A card on another branch of the clinic is outside this report.
    await insertPayment({
      id: FIXED_IDS(),
      branchId: BR_A2,
      method: "card",
      amount: 1111,
      createdAt: "2026-01-07T10:30:00.000Z",
      receiptNo: "R-J7-004",
    })

    now = new Date("2026-01-07T12:00:00.000Z")
    await run(ctxA(SEC_A), (scope) =>
      svc.addExpense(scope, d1.id, {
        category: "transport",
        amountPiastres: 1000,
        note: null,
        requestKey: randomUUID(),
      }),
    )

    now = new Date("2026-01-07T13:00:00.000Z")
    const closed = await run(ctxA(SEC_A), (scope) =>
      svc.close(scope, d1.id, { countedPiastres: 13990 }),
    )
    expect(closed.cashbox.expectedPiastres).toBe(14000)
    expect(closed.cashbox.differencePiastres).toBe(-10)

    const report = await run(ctxA(ACC_A), (scope) =>
      svc.report(scope, { branchId: BR_A1, date: "2026-01-07" }),
    )
    expect(report).toMatchObject({
      date: "2026-01-07",
      branchId: BR_A1,
      cashPaymentPiastres: 7000,
      cashRefundPiastres: 2000,
      expensePiastres: 1000,
      netCashMovementPiastres: 4000,
      openedCount: 1,
      closedCount: 1,
      closedDifferencePiastres: -10,
      nonCash: [
        { method: "card", paymentPiastres: 8000, refundPiastres: 500 },
        { method: "transfer", paymentPiastres: 0, refundPiastres: 0 },
        { method: "wallet", paymentPiastres: 0, refundPiastres: 0 },
        { method: "instapay", paymentPiastres: 0, refundPiastres: 0 },
      ],
    })
    expect(report.drawers).toEqual([
      expect.objectContaining({
        id: d1.id,
        userId: SEC_A,
        closedBy: SEC_A,
        expectedPiastres: 14000,
        countedPiastres: 13990,
        differencePiastres: -10,
      }),
    ])

    // An open drawer carries current expected, with null count and difference.
    now = new Date("2026-01-07T09:00:00.000Z")
    const d6 = await run(ctxA(SEC2_A), (scope) =>
      svc.open(scope, { branchId: BR_A4, openingPiastres: 2000 }),
    )
    await insertPayment({
      id: FIXED_IDS(),
      branchId: BR_A4,
      method: "cash",
      amount: 300,
      createdAt: "2026-01-06T22:00:00.000Z",
      cashboxId: d6.id,
      receivedBy: SEC2_A,
      receiptNo: "R-J7-005",
    })
    await insertPayment({
      id: FIXED_IDS(),
      branchId: BR_A4,
      method: "cash",
      amount: 400,
      createdAt: "2026-01-07T22:00:00.000Z",
      cashboxId: d6.id,
      receivedBy: SEC2_A,
      receiptNo: "R-J7-006",
    })
    const boundary = await run(ctxA(ACC_A), (scope) =>
      svc.report(scope, { branchId: BR_A4, date: "2026-01-07" }),
    )
    expect(boundary.cashPaymentPiastres).toBe(300)
    expect(boundary.drawers).toEqual([
      expect.objectContaining({
        id: d6.id,
        expectedPiastres: 2700,
        countedPiastres: null,
        differencePiastres: null,
        closedBy: null,
        closedAt: null,
      }),
    ])
  })

  it("nets the closed differences of a day to zero yet lists both drawers", async () => {
    now = new Date("2026-01-08T09:00:00.000Z")
    const plus = await run(ctxA(SEC_A), (scope) =>
      svc.open(scope, { branchId: BR_A1, openingPiastres: 1000 }),
    )
    now = new Date("2026-01-08T10:00:00.000Z")
    await run(ctxA(SEC_A), (scope) =>
      svc.close(scope, plus.id, { countedPiastres: 1100 }),
    )
    now = new Date("2026-01-08T11:00:00.000Z")
    const minus = await run(ctxA(SEC2_A), (scope) =>
      svc.open(scope, { branchId: BR_A1, openingPiastres: 1000 }),
    )
    now = new Date("2026-01-08T12:00:00.000Z")
    await run(ctxA(SEC2_A), (scope) =>
      svc.close(scope, minus.id, { countedPiastres: 900 }),
    )

    const report = await run(ctxA(OWNER_A), (scope) =>
      svc.report(scope, { branchId: BR_A1, date: "2026-01-08" }),
    )
    expect(report.closedDifferencePiastres).toBe(0)
    expect(report.openedCount).toBe(2)
    expect(report.closedCount).toBe(2)
    expect(report.drawers.map((drawer) => drawer.id)).toEqual([
      plus.id,
      minus.id,
    ])
    expect(report.drawers.map((drawer) => drawer.differencePiastres)).toEqual([
      100, -100,
    ])
  })

  it("refuses reports for a deleted branch", async () => {
    await expect(
      run(ctxA(OWNER_A), (scope) =>
        svc.report(scope, { branchId: BR_A_DELETED, date: "2026-01-07" }),
      ),
    ).rejects.toMatchObject(expectAppError("NOT_FOUND", 404))
  })

  it("closes at the opening instant when the clock has stepped back", async () => {
    now = new Date("2026-02-13T10:00:00.000Z")
    const drawer = await run(ctxA(SEC2_A), (scope) =>
      svc.open(scope, { branchId: BR_A1, openingPiastres: 500 }),
    )
    now = new Date("2026-02-13T09:30:00.000Z")
    const closed = await run(ctxA(SEC2_A), (scope) =>
      svc.close(scope, drawer.id, { countedPiastres: 500 }),
    )
    expect(closed.cashbox.closedAt).toBe("2026-02-13T10:00:00.000Z")
    expect(closed.cashbox.expectedPiastres).toBe(500)
    expect(closed.cashbox.differencePiastres).toBe(0)
  })

  it("PostgreSQL: two competing opens for one actor and branch yield one success", async (ctx) => {
    if (testDb.mode !== "postgres") {
      ctx.skip()
      return
    }
    const results = await Promise.allSettled([
      run(ctxA(ACC_A), (scope) =>
        svc.open(scope, { branchId: BR_A4, openingPiastres: 50 }),
      ),
      run(ctxA(ACC_A), (scope) =>
        svc.open(scope, { branchId: BR_A4, openingPiastres: 50 }),
      ),
    ])
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1)
    const rejected = results.find((r) => r.status === "rejected")
    expect(
      rejected?.status === "rejected" ? rejected.reason : undefined,
    ).toMatchObject(expectAppError("CONFLICT", 409))
  })

  it("PostgreSQL: an expense and a close on one drawer serialise under the drawer lock", async (ctx) => {
    if (testDb.mode !== "postgres") {
      ctx.skip()
      return
    }
    // Its own drawer, opened before the close time. The shared clock may sit
    // before the rollback drawer's opening time, which the table refuses.
    now = new Date("2026-02-12T10:00:00.000Z")
    const raceDrawer = await run(ctxA(SEC_A), (scope) =>
      svc.open(scope, { branchId: BR_A1, openingPiastres: 3000 }),
    )
    now = new Date("2026-02-12T11:00:00.000Z")
    const [expense, close] = await Promise.allSettled([
      run(ctxA(SEC_A), (scope) =>
        svc.addExpense(scope, raceDrawer.id, {
          category: "other",
          amountPiastres: 200,
          note: null,
          requestKey: randomUUID(),
        }),
      ),
      run(ctxA(SEC_A), (scope) =>
        svc.close(scope, raceDrawer.id, { countedPiastres: 2800 }),
      ),
    ])
    const closeOutcome =
      close.status === "rejected"
        ? describeRejection(close.reason)
        : "fulfilled"
    const expenseOutcome =
      expense.status === "rejected"
        ? describeRejection(expense.reason)
        : "fulfilled"
    expect(
      close.status,
      `close rejected: ${closeOutcome}; expense: ${expenseOutcome}`,
    ).toBe("fulfilled")
    if (close.status !== "fulfilled") return
    const expectedStored = expense.status === "fulfilled" ? 2800 : 3000
    expect(close.value.cashbox.expectedPiastres).toBe(expectedStored)
    if (expense.status === "rejected") {
      expect(expense.reason).toMatchObject(expectAppError("CONFLICT", 409))
    }
  })
})
