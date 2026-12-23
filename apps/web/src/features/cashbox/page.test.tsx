import type { ClinicProfile } from "@clinic-os/shared/administration"
import type { Cashbox, DailyReport } from "@clinic-os/shared/billing"
import type { Role } from "@clinic-os/shared/permissions"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, describe, expect, it, vi } from "vitest"
import { ApiError, formatEgp, parseEgp } from "../../lib/client.ts"
import {
  activeCashboxBranch,
  CashboxPage,
  canActCashbox,
  canCloseOtherDrawers,
  canReadCashbox,
  cashboxErrorKey,
  closeOtherVisible,
  nextIntentKey,
  staffNameOf,
} from "./page.tsx"

const CLINIC = "0195f2a0-6c1d-7a00-8000-0000000000c1"
const BRANCH = "0195f2a0-6c1d-7a00-8000-0000000000b1"
const BRANCH_B = "0195f2a0-6c1d-7a00-8000-0000000000b2"
const USER_SARA = "0195f2a0-6c1d-7a00-8000-0000000000a1"
const USER_MOHAMED = "0195f2a0-6c1d-7a00-8000-0000000000a2"
const DRAWER_SARA = "0195f2a0-6c1d-7a00-8000-0000000000d1"
const DRAWER_MOHAMED = "0195f2a0-6c1d-7a00-8000-0000000000d2"
const NOW = "2026-01-07T07:00:00.000Z"
const DATE = "2026-01-07"

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function drawer(
  id: string,
  userId: string,
  patch: Partial<Cashbox> = {},
): Cashbox {
  return {
    id,
    branchId: BRANCH,
    userId,
    closedBy: null,
    openedAt: NOW,
    closedAt: null,
    openingPiastres: 10000,
    expectedPiastres: 14000,
    countedPiastres: null,
    differencePiastres: null,
    ...patch,
  }
}

const PROFILE: ClinicProfile = {
  clinic: { id: CLINIC, name: "عيادة تجريبية" },
  branches: [{ id: BRANCH, name: "فرع المعادي", address: null, phone: null }],
  providers: [],
}

const STAFF = [
  { userId: USER_SARA, name: "سارة", active: true },
  { userId: USER_MOHAMED, name: "محمد", active: true },
]

const NON_CASH = [
  { method: "card" as const, paymentPiastres: 8000, refundPiastres: 500 },
  { method: "transfer" as const, paymentPiastres: 0, refundPiastres: 0 },
  { method: "wallet" as const, paymentPiastres: 0, refundPiastres: 0 },
  { method: "instapay" as const, paymentPiastres: 0, refundPiastres: 0 },
] as const

// Two closed drawers with +100 and -100 differences: the total is zero but both show.
function report(overrides: Partial<DailyReport> = {}): DailyReport {
  return {
    date: DATE,
    branchId: BRANCH,
    cashPaymentPiastres: 7000,
    cashRefundPiastres: 2000,
    expensePiastres: 1000,
    netCashMovementPiastres: 4000,
    openedCount: 2,
    closedCount: 2,
    closedDifferencePiastres: 0,
    nonCash: [...NON_CASH],
    drawers: [
      drawer(DRAWER_SARA, USER_SARA, {
        closedAt: NOW,
        countedPiastres: 14100,
        differencePiastres: 100,
      }),
      drawer(DRAWER_MOHAMED, USER_MOHAMED, {
        closedAt: NOW,
        countedPiastres: 13900,
        differencePiastres: -100,
      }),
    ],
    ...overrides,
  }
}

function render(
  role: Role,
  openBox: Cashbox | null = null,
  daily = report(),
): string {
  const client = new QueryClient()
  client.setQueryData(["cashbox", CLINIC, "profile"], PROFILE)
  client.setQueryData(["cashbox", CLINIC, "staff"], STAFF)
  client.setQueryData(["cashbox", CLINIC, "open", BRANCH], openBox)
  client.setQueryData(["cashbox", CLINIC, "report", BRANCH, DATE], daily)
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <CashboxPage
        locale="ar"
        membership={{ clinicId: CLINIC, role }}
        clinicId={CLINIC}
        now={NOW}
      />
    </QueryClientProvider>,
  )
}

describe("money parsing and signed display", () => {
  it("reads counted 139.90 as 13990 piastres and rejects three decimals", () => {
    expect(parseEgp("139.90")).toBe(13990)
    expect(parseEgp("1.234")).toBeNull()
  })

  it("shows a +4000 net as EGP 40.00 and a -10 difference as negative 0.10", () => {
    expect(formatEgp(4000, "en")).toContain("40.00")
    expect(formatEgp(-10, "en")).toContain("0.10")
    expect(formatEgp(-10, "en")).toContain("-")
    expect(formatEgp(14000, "en")).toContain("140.00")
  })

  it("shows +100 and -100 drawer differences beside a zero total", () => {
    const markup = render("owner")
    expect(markup).toContain("1.00")
    expect(markup).toContain("-1.00")
    expect(markup).toContain("0.00")
  })
})

describe("cashbox screen", () => {
  it("renders the Arabic title with LTR signed numbers and the nonCash rows", () => {
    const markup = render("secretary")
    expect(markup).toContain('lang="ar" dir="rtl"')
    expect(markup).toContain(">الخزنة</h1>")
    expect(markup).toContain('dir="ltr"')
    expect(markup).toContain(">بطاقة<")
  })

  it("offers closing another employee's drawer only to the owner", () => {
    const withOpenDrawer = report({ drawers: [drawer(DRAWER_SARA, USER_SARA)] })
    expect(render("owner", null, withOpenDrawer)).toContain(
      "إغلاق خزنة موظف آخر",
    )
    expect(render("accountant", null, withOpenDrawer)).not.toContain(
      "إغلاق خزنة موظف آخر",
    )
    expect(render("secretary", null, withOpenDrawer)).not.toContain(
      "إغلاق خزنة موظف آخر",
    )
  })

  it("names each drawer's employee from the staff directory", () => {
    const markup = render("owner")
    expect(markup).toContain("سارة")
    expect(markup).toContain("محمد")
  })

  it("makes zero queries for a role without billing:read", () => {
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response("{}"),
    )
    vi.stubGlobal("fetch", fetchMock)
    const markup = render("doctor")
    expect(canReadCashbox("doctor")).toBe(false)
    expect(markup).toContain("ليس لديك صلاحية")
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe("role and branch rules", () => {
  it("keeps close-other for owners and billing:write for acting roles", () => {
    expect(canCloseOtherDrawers("owner")).toBe(true)
    expect(canCloseOtherDrawers("accountant")).toBe(false)
    expect(canActCashbox("accountant")).toBe(true)
    expect(canActCashbox("nurse")).toBe(false)
  })

  it("shows close-other only on an open drawer that is not the owner's own", () => {
    const open = drawer(DRAWER_SARA, USER_SARA)
    const own = drawer(DRAWER_MOHAMED, USER_MOHAMED)
    expect(closeOtherVisible("owner", open, null)).toBe(true)
    expect(closeOtherVisible("owner", open, own)).toBe(true)
    expect(closeOtherVisible("owner", own, own)).toBe(false)
    expect(closeOtherVisible("owner", { ...open, closedAt: NOW }, null)).toBe(
      false,
    )
    expect(closeOtherVisible("accountant", open, null)).toBe(false)
  })

  it("opens on the first active branch by id unless the chosen one exists", () => {
    const profile: ClinicProfile = {
      ...PROFILE,
      branches: [
        { id: BRANCH_B, name: "ب", address: null, phone: null },
        { id: BRANCH, name: "أ", address: null, phone: null },
      ],
    }
    expect(activeCashboxBranch(profile, null)).toBe(BRANCH)
    expect(activeCashboxBranch(profile, BRANCH_B)).toBe(BRANCH_B)
  })

  it("names an unknown staff member with the fallback label", () => {
    expect(
      staffNameOf(STAFF, "0195f2a0-6c1d-7a00-8000-0000000000ff", "مجهول"),
    ).toBe("مجهول")
  })
})

describe("expense retries and conflicts", () => {
  it("reuses the expense key for identical retries and mints a fresh one after an edit", () => {
    let counter = 0
    const mint = () => `k${++counter}`
    const first = nextIntentKey(null, '{"amount":1000}', mint)
    expect(nextIntentKey(first, '{"amount":1000}', mint).key).toBe(first.key)
    expect(nextIntentKey(first, '{"amount":1100}', mint).key).not.toBe(
      first.key,
    )
  })

  it("maps a stale close 409 to its localized conflict message", () => {
    const error = new ApiError(409, "CONFLICT", "errors.conflict")
    expect(cashboxErrorKey(error)).toBe("errors.conflict")
  })
})

// Deferred to Playwright: keyboard branch and date changes, and the live
// double-click and stale-close flows, since the repo has no jsdom.
