import type { Id } from "@clinic-os/shared/base"
import {
  bigintToSafeSigned,
  type Cashbox,
  cashboxSchema,
  cashDifference,
  type DailyReport,
  dailyReportSchema,
  type ExpenseDto,
  expectedCash,
  expenseDtoSchema,
  NON_CASH_METHODS,
} from "@clinic-os/shared/billing"
import { cairoDayBounds } from "@clinic-os/shared/free-slots"
import { AppError } from "../../lib/http.ts"
import type { TenantContext } from "../../lib/tenancy.ts"
import {
  branchFlowTotals,
  closeDrawer,
  type DrawerRow,
  type ExpenseRow,
  findActiveBranch,
  findExpenseByKey,
  findOwnOpenDrawer,
  insertCashboxAudit,
  insertDrawer,
  insertExpense,
  lockDrawer,
  nonCashPaymentTotals,
  nonCashRefundTotals,
  reportDrawers,
  sumDrawerFlows,
  toSafeSigned,
} from "./repo.ts"

export interface CashboxRepo {
  readonly findActiveBranch: typeof findActiveBranch
  readonly findOwnOpenDrawer: typeof findOwnOpenDrawer
  readonly lockDrawer: typeof lockDrawer
  readonly insertDrawer: typeof insertDrawer
  readonly sumDrawerFlows: typeof sumDrawerFlows
  readonly closeDrawer: typeof closeDrawer
  readonly findExpenseByKey: typeof findExpenseByKey
  readonly insertExpense: typeof insertExpense
  readonly insertCashboxAudit: typeof insertCashboxAudit
  readonly branchFlowTotals: typeof branchFlowTotals
  readonly nonCashPaymentTotals: typeof nonCashPaymentTotals
  readonly nonCashRefundTotals: typeof nonCashRefundTotals
  readonly reportDrawers: typeof reportDrawers
}

export interface CashboxServiceDeps {
  readonly clock: () => Date
  readonly newId: () => Id
  readonly repo?: CashboxRepo | undefined
}

export interface CashboxOpenInput {
  readonly branchId: Id
  readonly openingPiastres: number
}

export interface CashboxCloseInput {
  readonly countedPiastres: number
}

export interface ExpenseInput {
  readonly category: ExpenseDto["category"]
  readonly amountPiastres: number
  readonly note: string | null
  readonly requestKey: string
}

export interface ExpenseResult {
  readonly expense: ExpenseDto
  readonly created: boolean
}

export interface CloseResult {
  readonly cashbox: Cashbox
  readonly created: boolean
}

export interface ReportInput {
  readonly branchId: Id
  readonly date: string
}

export interface CashboxService {
  current(scope: TenantContext, branchId: Id): Promise<Cashbox | null>
  open(scope: TenantContext, input: CashboxOpenInput): Promise<Cashbox>
  addExpense(
    scope: TenantContext,
    cashboxId: Id,
    input: ExpenseInput,
  ): Promise<ExpenseResult>
  close(
    scope: TenantContext,
    cashboxId: Id,
    input: CashboxCloseInput,
  ): Promise<CloseResult>
  report(scope: TenantContext, input: ReportInput): Promise<DailyReport>
}

const DEFAULT_REPO: CashboxRepo = {
  findActiveBranch,
  findOwnOpenDrawer,
  lockDrawer,
  insertDrawer,
  sumDrawerFlows,
  closeDrawer,
  findExpenseByKey,
  insertExpense,
  insertCashboxAudit,
  branchFlowTotals,
  nonCashPaymentTotals,
  nonCashRefundTotals,
  reportDrawers,
}

const OPEN_DRAWER_INDEX = "cashbox_sessions_open_drawer_uq"

// Walks the error cause chain: the driver wraps the SQLSTATE one level down.
function isOpenDrawerConflict(error: unknown): boolean {
  const visited = new Set<unknown>()
  let current: unknown = error
  while (
    typeof current === "object" &&
    current !== null &&
    !visited.has(current)
  ) {
    visited.add(current)
    const code = "code" in current ? current.code : undefined
    const constraint =
      "constraint" in current
        ? current.constraint
        : "constraint_name" in current
          ? current.constraint_name
          : undefined
    if (code === "23505" && constraint === OPEN_DRAWER_INDEX) {
      return true
    }
    current = "cause" in current ? current.cause : undefined
  }
  return false
}

// Expected cash for an open drawer comes from its live flows; a closed
// drawer keeps the figure stored at close.
async function currentExpected(
  repo: CashboxRepo,
  scope: TenantContext,
  drawer: DrawerRow,
): Promise<number> {
  const flows = await repo.sumDrawerFlows(scope, drawer.id)
  return expectedCash({
    openingPiastres: drawer.openingPiastres,
    cashPaymentPiastres: flows.cashPayments,
    cashRefundPiastres: flows.cashRefunds,
    expensePiastres: flows.expenses,
  })
}

// The table requires closed_at >= opened_at. A server clock that steps back
// after the drawer opened must not refuse the close, so the later instant wins.
function closingInstant(clock: Date, openedAt: string): string {
  const openedMs = Date.parse(openedAt)
  if (Number.isNaN(openedMs)) throw new Error("Drawer has an invalid open time")
  return clock.getTime() >= openedMs
    ? clock.toISOString()
    : new Date(openedMs).toISOString()
}

function storedExpected(drawer: DrawerRow): number {
  if (drawer.expectedPiastres === null) {
    throw new Error("Closed drawer is missing its expected cash")
  }
  return drawer.expectedPiastres
}

function toCashbox(drawer: DrawerRow, expectedPiastres: number): Cashbox {
  const closed = drawer.closedAt !== null
  const difference =
    closed && drawer.countedPiastres !== null
      ? cashDifference(drawer.countedPiastres, expectedPiastres)
      : null
  return cashboxSchema.parse({
    id: drawer.id,
    branchId: drawer.branchId,
    userId: drawer.userId,
    closedBy: drawer.closedBy,
    openedAt: drawer.openedAt,
    closedAt: drawer.closedAt,
    openingPiastres: drawer.openingPiastres,
    expectedPiastres,
    countedPiastres: drawer.countedPiastres,
    differencePiastres: difference,
  })
}

function toExpense(row: ExpenseRow): ExpenseDto {
  return expenseDtoSchema.parse({
    id: row.id,
    cashboxId: row.cashboxId,
    category: row.category,
    amountPiastres: row.amountPiastres,
    note: row.note,
    createdAt: row.createdAt,
  })
}

// Same box, category, amount and note means the same request.
function isSameExpense(
  existing: ExpenseRow,
  cashboxId: Id,
  input: ExpenseInput,
): boolean {
  return (
    existing.cashboxId === cashboxId &&
    existing.category === input.category &&
    existing.amountPiastres === input.amountPiastres &&
    existing.note === input.note
  )
}

export function createCashboxService(deps: CashboxServiceDeps): CashboxService {
  const repo = deps.repo ?? DEFAULT_REPO

  return {
    async current(scope, branchId) {
      const active = await repo.findActiveBranch(scope, branchId)
      if (!active) throw new AppError("NOT_FOUND")
      const drawer = await repo.findOwnOpenDrawer(scope, branchId)
      if (drawer === undefined) return null
      return toCashbox(drawer, await currentExpected(repo, scope, drawer))
    },

    async open(scope, input) {
      const active = await repo.findActiveBranch(scope, input.branchId)
      if (!active) throw new AppError("NOT_FOUND")

      const existing = await repo.findOwnOpenDrawer(scope, input.branchId)
      if (existing !== undefined) throw new AppError("CONFLICT")

      const id = deps.newId()
      const openedAt = deps.clock().toISOString()
      try {
        await repo.insertDrawer(scope, {
          id,
          branchId: input.branchId,
          openedAt,
          openingPiastres: input.openingPiastres,
        })
      } catch (error: unknown) {
        // A concurrent open for the same user and branch loses here.
        if (isOpenDrawerConflict(error)) throw new AppError("CONFLICT")
        throw error
      }

      await repo.insertCashboxAudit(scope, {
        id: deps.newId(),
        entity: "cashbox_session",
        entityId: id,
        action: "create",
        diffJson: { amountPiastres: input.openingPiastres },
        createdAt: openedAt,
      })

      return toCashbox(
        {
          id,
          branchId: input.branchId,
          userId: scope.userId,
          closedBy: null,
          openedAt,
          closedAt: null,
          openingPiastres: input.openingPiastres,
          expectedPiastres: null,
          countedPiastres: null,
        },
        input.openingPiastres,
      )
    },

    async addExpense(scope, cashboxId, input) {
      // The drawer row lock serialises expenses with closes and cash payments.
      const drawer = await repo.lockDrawer(scope, cashboxId)
      if (drawer === undefined) throw new AppError("NOT_FOUND")
      if (drawer.userId !== scope.userId) throw new AppError("FORBIDDEN")

      // Replay is checked before the open check, so an exact retry still
      // succeeds after the drawer closes.
      const replay = await repo.findExpenseByKey(scope, input.requestKey)
      if (replay !== undefined) {
        if (!isSameExpense(replay, cashboxId, input)) {
          throw new AppError("CONFLICT")
        }
        return { expense: toExpense(replay), created: false }
      }

      if (drawer.closedAt !== null) throw new AppError("CONFLICT")

      const expected = await currentExpected(repo, scope, drawer)
      if (input.amountPiastres > expected) throw new AppError("CONFLICT")

      const id = deps.newId()
      const createdAt = deps.clock().toISOString()
      await repo.insertExpense(scope, {
        id,
        cashboxId,
        category: input.category,
        amountPiastres: input.amountPiastres,
        note: input.note,
        requestKey: input.requestKey,
        createdAt,
      })
      await repo.insertCashboxAudit(scope, {
        id: deps.newId(),
        entity: "expense",
        entityId: id,
        action: "create",
        diffJson: {
          kind: input.category,
          amountPiastres: input.amountPiastres,
        },
        createdAt,
      })

      return {
        expense: toExpense({
          id,
          cashboxId,
          category: input.category,
          amountPiastres: input.amountPiastres,
          note: input.note,
          createdAt,
          requestKey: input.requestKey,
        }),
        created: true,
      }
    },

    async close(scope, cashboxId, input) {
      const drawer = await repo.lockDrawer(scope, cashboxId)
      if (drawer === undefined) throw new AppError("NOT_FOUND")
      // A drawer left open by an absent employee needs the owner to reconcile.
      if (drawer.userId !== scope.userId && scope.role !== "owner") {
        throw new AppError("FORBIDDEN")
      }

      if (drawer.closedAt !== null) {
        if (drawer.countedPiastres === input.countedPiastres) {
          return {
            cashbox: toCashbox(drawer, storedExpected(drawer)),
            created: false,
          }
        }
        throw new AppError("CONFLICT")
      }

      const active = await repo.findActiveBranch(scope, drawer.branchId)
      if (!active) throw new AppError("NOT_FOUND")

      // Read in a later statement, so every payment committed before the
      // lock is included and later ones wait for the close to finish.
      const expected = await currentExpected(repo, scope, drawer)
      const closedAt = closingInstant(deps.clock(), drawer.openedAt)
      await repo.closeDrawer(
        scope,
        {
          id: drawer.id,
          closedAt,
          expectedPiastres: expected,
          countedPiastres: input.countedPiastres,
          closedBy: scope.userId,
        },
        closedAt,
      )
      await repo.insertCashboxAudit(scope, {
        id: deps.newId(),
        entity: "cashbox_session",
        entityId: drawer.id,
        action: "update",
        diffJson: {
          amountPiastres: input.countedPiastres,
          differencePiastres: cashDifference(input.countedPiastres, expected),
        },
        createdAt: closedAt,
      })

      return {
        cashbox: toCashbox(
          {
            ...drawer,
            closedBy: scope.userId,
            closedAt,
            expectedPiastres: expected,
            countedPiastres: input.countedPiastres,
          },
          expected,
        ),
        created: true,
      }
    },

    async report(scope, input) {
      // The branch must be live before any figure is read.
      const active = await repo.findActiveBranch(scope, input.branchId)
      if (!active) throw new AppError("NOT_FOUND")

      const bounds = cairoDayBounds(input.date)
      const totals = await repo.branchFlowTotals(
        scope,
        input.branchId,
        bounds.startsAt,
        bounds.endsAt,
      )
      const paymentRows = await repo.nonCashPaymentTotals(
        scope,
        input.branchId,
        bounds.startsAt,
        bounds.endsAt,
      )
      const refundRows = await repo.nonCashRefundTotals(
        scope,
        input.branchId,
        bounds.startsAt,
        bounds.endsAt,
      )
      const drawers = await repo.reportDrawers(
        scope,
        input.branchId,
        bounds.startsAt,
        bounds.endsAt,
      )

      const cashPayment = toSafeSigned(totals.cashPaymentPiastres)
      const cashRefund = toSafeSigned(totals.cashRefundPiastres)
      const expense = toSafeSigned(totals.expensePiastres)
      const net = bigintToSafeSigned(
        BigInt(cashPayment) - BigInt(cashRefund) - BigInt(expense),
      )

      const nonCash = NON_CASH_METHODS.map((method) => ({
        method,
        paymentPiastres: toSafeSigned(
          paymentRows.find((row) => row.method === method)?.amount ?? "0",
        ),
        refundPiastres: toSafeSigned(
          refundRows.find((row) => row.method === method)?.amount ?? "0",
        ),
      }))

      return dailyReportSchema.parse({
        date: input.date,
        branchId: input.branchId,
        cashPaymentPiastres: cashPayment,
        cashRefundPiastres: cashRefund,
        expensePiastres: expense,
        netCashMovementPiastres: net,
        openedCount: totals.openedCount,
        closedCount: totals.closedCount,
        closedDifferencePiastres: toSafeSigned(totals.closedDifferencePiastres),
        nonCash: nonCash,
        drawers: drawers.map((row) => toCashbox(row, row.expectedPiastres)),
      })
    },
  }
}
