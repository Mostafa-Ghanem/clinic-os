import { translate } from "@clinic-os/i18n"
import type { Ledger, PaymentCreate } from "@clinic-os/shared/billing"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, describe, expect, it, vi } from "vitest"
import { parseEgp } from "../../lib/client.ts"
import { nextIntentKey, parseAmount } from "./page.tsx"
import quickPayAr from "./quick-pay/ar.json" with { type: "json" }
import quickPayEn from "./quick-pay/en.json" with { type: "json" }
import {
  createQuickPayController,
  newPaymentId,
  QuickPay,
  type QuickPayController,
  quickPayAccess,
} from "./quick-pay.tsx"

const CLINIC = "0195f2a0-6c1d-7a00-8000-0000000000c1"
const OTHER_CLINIC = "0195f2a0-6c1d-7a00-8000-0000000000c2"
const PATIENT_A = "0195f2a0-6c1d-7a00-8000-0000000000e1"
const PATIENT_B = "0195f2a0-6c1d-7a00-8000-0000000000e2"
const BRANCH = "0195f2a0-6c1d-7a00-8000-0000000000b1"
const CHARGE = "0195f2a0-6c1d-7a00-8000-0000000000f1"
const PAYMENT_OLD = "0195f2a0-6c1d-7a00-8000-0000000000f2"
const PAYMENT_NEW = "0195f2a0-6c1d-7a00-8000-0000000000f3"
const BOX = "0195f2a0-6c1d-7a00-8000-0000000000a1"
const NOW = "2026-01-07T07:00:00.000Z"

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function payment(
  id: string,
  amountPiastres: number,
): Ledger["payments"][number] {
  return {
    id,
    branchId: BRANCH,
    chargeId: CHARGE,
    amountPiastres,
    method: "card",
    cashboxId: null,
    reference: null,
    receiptNo: "R-ABCDEFGHJKLM",
    receivedBy: null,
    refundedPiastres: 0,
    createdAt: NOW,
  }
}

// A controller with a fake POST and fixed request keys. Each mint is distinct.
function harness(post = vi.fn(async (..._args: unknown[]) => undefined)) {
  let minted = 0
  const controller: QuickPayController = createQuickPayController({
    clinicId: CLINIC,
    patientId: PATIENT_A,
    post: (clinicId, patientId, body: PaymentCreate) =>
      post(clinicId, patientId, body),
    mintKey: () => {
      minted += 1
      return `key-${minted}`
    },
  })
  controller.edit({ branchId: BRANCH, method: "cash", amount: "40.00" })
  return { controller, post }
}

function sentKeys(post: ReturnType<typeof vi.fn>): unknown[] {
  return post.mock.calls.map((call) => (call[2] as PaymentCreate).requestKey)
}

describe("quickPayAccess", () => {
  it("allows only billing writers of the same clinic", () => {
    expect(quickPayAccess({ clinicId: CLINIC, role: "owner" }, CLINIC)).toBe(
      true,
    )
    expect(
      quickPayAccess({ clinicId: CLINIC, role: "accountant" }, CLINIC),
    ).toBe(true)
    expect(
      quickPayAccess({ clinicId: CLINIC, role: "secretary" }, CLINIC),
    ).toBe(true)
    expect(quickPayAccess({ clinicId: CLINIC, role: "doctor" }, CLINIC)).toBe(
      false,
    )
    expect(
      quickPayAccess({ clinicId: CLINIC, role: "branch_manager" }, CLINIC),
    ).toBe(false)
    expect(
      quickPayAccess({ clinicId: CLINIC, role: "owner" }, OTHER_CLINIC),
    ).toBe(false)
    expect(quickPayAccess(null, CLINIC)).toBe(false)
  })
})

describe("quick pay submit controller", () => {
  it("sends one POST for two submits in a row", async () => {
    const { controller, post } = harness()
    const first = controller.submit(BOX)
    const second = controller.submit(BOX)
    expect(await second).toEqual({ outcome: "blocked" })
    expect(await first).toEqual({ outcome: "saved" })
    expect(post).toHaveBeenCalledTimes(1)
  })

  it("sends nothing after a saved payment is cleared", async () => {
    const { controller, post } = harness()
    expect(await controller.submit(BOX)).toEqual({ outcome: "saved" })
    expect(await controller.submit(BOX)).toEqual({ outcome: "blocked" })
    expect(post).toHaveBeenCalledTimes(1)
  })

  it("sends the same key when a network failure is retried", async () => {
    const post = vi
      .fn(async (..._args: unknown[]) => undefined)
      .mockRejectedValueOnce(new TypeError("network"))
    const { controller } = harness(post)
    const failed = await controller.submit(BOX)
    expect(failed.outcome).toBe("failed")
    expect(controller.draft().amount).toBe("40.00")
    expect(await controller.submit(BOX)).toEqual({ outcome: "saved" })
    expect(post).toHaveBeenCalledTimes(2)
    const [firstKey, retryKey] = sentKeys(post)
    expect(retryKey).toBe(firstKey)
  })

  it("mints a new key when the amount changes from 40.00 to 50.00", async () => {
    const { controller, post } = harness(
      vi
        .fn(async (..._args: unknown[]) => undefined)
        .mockRejectedValueOnce(new TypeError("network")),
    )
    await controller.submit(BOX)
    controller.edit({ amount: "50.00" })
    expect(await controller.submit(BOX)).toEqual({ outcome: "saved" })
    const [firstKey, secondKey] = sentKeys(post)
    expect(secondKey).not.toBe(firstKey)
    expect(post.mock.calls[1]?.[2]).toMatchObject({ amountPiastres: 5000 })
  })

  it("clears the amount and the request key when the patient changes", async () => {
    const { controller, post } = harness(
      vi
        .fn(async (..._args: unknown[]) => undefined)
        .mockRejectedValueOnce(new TypeError("network")),
    )
    await controller.submit(BOX)
    controller.selectPatient(PATIENT_B)
    expect(controller.patientId()).toBe(PATIENT_B)
    expect(controller.draft().amount).toBe("")
    expect(controller.draft().branchId).toBe("")
    controller.edit({ branchId: BRANCH, method: "cash", amount: "40.00" })
    expect(await controller.submit(BOX)).toEqual({ outcome: "saved" })
    expect(post.mock.calls[1]?.[1]).toBe(PATIENT_B)
    expect(sentKeys(post)[1]).not.toBe(sentKeys(post)[0])
  })

  it("sends nothing for cash without an open drawer", async () => {
    const { controller, post } = harness()
    expect(await controller.submit(null)).toEqual({ outcome: "blocked" })
    expect(post).not.toHaveBeenCalled()
  })

  it("does not require a drawer for card, and sends no drawer id", async () => {
    const { controller, post } = harness()
    controller.edit({ method: "card", reference: "  REF-1  " })
    expect(await controller.submit(null)).toEqual({ outcome: "saved" })
    expect(post.mock.calls[0]?.[2]).toMatchObject({
      cashboxId: null,
      reference: "REF-1",
      method: "card",
    })
  })

  it("sends nothing for an invalid or zero amount or without a branch", async () => {
    const { controller, post } = harness()
    controller.edit({ amount: "1.234" })
    expect(await controller.submit(BOX)).toEqual({ outcome: "blocked" })
    controller.edit({ amount: "0" })
    expect(await controller.submit(BOX)).toEqual({ outcome: "blocked" })
    controller.edit({ amount: "40.00", branchId: "" })
    expect(await controller.submit(BOX)).toEqual({ outcome: "blocked" })
    expect(post).not.toHaveBeenCalled()
  })

  it("keeps the draft after a failure such as a 409", async () => {
    const post = vi
      .fn(async (..._args: unknown[]) => undefined)
      .mockRejectedValueOnce(new Error("conflict"))
    const { controller } = harness(post)
    const outcome = await controller.submit(BOX)
    expect(outcome.outcome).toBe("failed")
    expect(controller.draft()).toMatchObject({
      amount: "40.00",
      branchId: BRANCH,
    })
    expect(controller.lastError()).toBeInstanceOf(Error)
  })
})

describe("quick pay helpers", () => {
  it("finds the payment a save created", () => {
    const payments = [payment(PAYMENT_NEW, 5000), payment(PAYMENT_OLD, 10000)]
    expect(newPaymentId([PAYMENT_OLD], payments)).toBe(PAYMENT_NEW)
    expect(newPaymentId([PAYMENT_OLD, PAYMENT_NEW], payments)).toBeNull()
  })

  it("reuses the request key for an unchanged payload", () => {
    const mint = vi.fn(() => "key-1")
    const first = nextIntentKey(null, "payload-40", mint)
    expect(nextIntentKey(first, "payload-40", mint).key).toBe("key-1")
    expect(mint).toHaveBeenCalledTimes(1)
  })

  it("parses 40.00 and 50.00 as piastres", () => {
    expect(parseAmount("40.00")).toBe(4000)
    expect(parseAmount("50.00")).toBe(5000)
    expect(parseEgp("50.00")).toBe(5000)
  })
})

describe("quick pay render", () => {
  function renderQuickPay(
    role: "owner" | "secretary" | "accountant" | "doctor" | "branch_manager",
    clinicId = CLINIC,
    membershipClinic = CLINIC,
  ): string {
    return renderToStaticMarkup(
      <QueryClientProvider client={new QueryClient()}>
        <QuickPay
          locale="ar"
          membership={{ clinicId: membershipClinic, role }}
          clinicId={clinicId}
        />
      </QueryClientProvider>,
    )
  }

  it("makes no request and shows no quick pay screen for doctor and branch_manager", () => {
    const fetchSpy = vi.fn()
    vi.stubGlobal("fetch", fetchSpy)
    for (const role of ["doctor", "branch_manager"] as const) {
      const html = renderQuickPay(role)
      expect(html).toContain(translate("ar", "errors.forbidden"))
      expect(html).not.toContain(quickPayAr.title)
    }
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it("shows the search step to a billing writer without fetching", () => {
    const fetchSpy = vi.fn()
    vi.stubGlobal("fetch", fetchSpy)
    const html = renderQuickPay("accountant")
    expect(html).toContain(quickPayAr.title)
    expect(html).toContain(quickPayAr.choosePatient)
    expect(html).toContain(quickPayAr.search)
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it("forbids a session of another clinic", () => {
    const html = renderQuickPay("owner", CLINIC, OTHER_CLINIC)
    expect(html).toContain(translate("ar", "errors.forbidden"))
  })
})

describe("quick pay dictionaries", () => {
  it("has the same keys in Arabic and English", () => {
    expect(Object.keys(quickPayAr).sort()).toEqual(
      Object.keys(quickPayEn).sort(),
    )
  })

  it("uses the packet strings for the required keys", () => {
    expect(quickPayAr.title).toBe("دفع سريع")
    expect(quickPayEn.title).toBe("Quick pay")
    expect(quickPayAr.choosePatient).toBe("اختر المريض")
    expect(quickPayEn.choosePatient).toBe("Choose a patient")
    expect(quickPayAr.unpaid).toBe("رسوم غير مسددة")
    expect(quickPayEn.unpaid).toBe("Unpaid charges")
    expect(quickPayAr.onAccount).toBe("دفعة تحت الحساب")
    expect(quickPayEn.onAccount).toBe("Payment on account")
    expect(quickPayAr.newBalance).toBe("الرصيد الجديد")
    expect(quickPayEn.newBalance).toBe("New balance")
  })
})
