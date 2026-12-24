import { translate } from "@clinic-os/i18n"
import type { ClinicProfile } from "@clinic-os/shared/administration"
import type {
  ChargeDto,
  Ledger,
  PaymentDto,
  Receipt,
} from "@clinic-os/shared/billing"
import type { Role } from "@clinic-os/shared/permissions"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, describe, expect, it, vi } from "vitest"
import { ApiError, formatEgp, parseEgp } from "../../lib/client.ts"
import {
  billingErrorText,
  ChargeLabel,
  canCorrectBilling,
  canReadBilling,
  netOf,
  nextIntentKey,
  PatientBilling,
  PaymentForm,
  PaymentLabel,
  parseAmount,
  patientBillingKey,
  piastresToInput,
  ReceiptPrint,
} from "./page.tsx"

const CLINIC = "0195f2a0-6c1d-7a00-8000-0000000000c1"
const PATIENT = "0195f2a0-6c1d-7a00-8000-0000000000e1"
const BRANCH = "0195f2a0-6c1d-7a00-8000-0000000000b1"
const CHARGE = "0195f2a0-6c1d-7a00-8000-0000000000f1"
const PAYMENT = "0195f2a0-6c1d-7a00-8000-0000000000f2"
const NOW = "2026-01-07T07:00:00.000Z"

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const CHARGE_DTO: ChargeDto = {
  id: CHARGE,
  serviceId: "0195f2a0-6c1d-7a00-8000-0000000000d1",
  appointmentId: null,
  amountPiastres: 10000,
  discountPiastres: 1000,
  netPiastres: 9000,
  outstandingPiastres: 7000,
  voided: false,
  createdAt: NOW,
}

const PAYMENT_DTO: PaymentDto = {
  id: PAYMENT,
  branchId: BRANCH,
  chargeId: CHARGE,
  amountPiastres: 4000,
  method: "card",
  cashboxId: null,
  reference: "REF-SECRET-123",
  receiptNo: "R-ABCDEFGHJKLM",
  receivedBy: null,
  refundedPiastres: 2000,
  createdAt: NOW,
}

function ledgerWith(balancePiastres: number): Ledger {
  return {
    balancePiastres,
    charges: [CHARGE_DTO],
    payments: [PAYMENT_DTO],
    page: 1,
    pageSize: 20,
    chargeTotal: 9000,
    paymentTotal: 4000,
  }
}

const PROFILE: ClinicProfile = {
  clinic: { id: CLINIC, name: "عيادة تجريبية" },
  branches: [
    {
      id: BRANCH,
      name: "فرع المعادي",
      address: "شارع 9",
      phone: "+201001234567",
    },
  ],
  providers: [],
}

function render(role: Role, balance = 7000): string {
  const client = new QueryClient()
  client.setQueryData(
    ["billing", CLINIC, "ledger", PATIENT, 1],
    ledgerWith(balance),
  )
  client.setQueryData(["billing", CLINIC, "profile"], PROFILE)
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <PatientBilling
        locale="ar"
        membership={{ clinicId: CLINIC, role }}
        clinicId={CLINIC}
        patientId={PATIENT}
      />
    </QueryClientProvider>,
  )
}

describe("money parsing and display", () => {
  it("parses Arabic digits with the Arabic decimal mark to piastres", () => {
    expect(parseAmount("١٢٫٣٤")).toBe(1234)
    expect(parseAmount("12.5")).toBe(1250)
  })

  it("rejects three decimals and blank text", () => {
    expect(parseAmount("1.234")).toBeNull()
    expect(parseAmount("")).toBeNull()
  })

  it("shows a negative balance in English with an LTR amount", () => {
    expect(formatEgp(-1000, "en")).toContain("10.00")
    expect(formatEgp(-1000, "en")).toContain("-")
  })

  it("round-trips a shortcut amount through the parser", () => {
    expect(piastresToInput(1234)).toBe("12.34")
    expect(parseEgp(piastresToInput(5000))).toBe(5000)
  })

  it("nets a 10000 service with a 1000 discount to 90.00", () => {
    expect(netOf(10000, 1000)).toBe(9000)
    expect(formatEgp(netOf(10000, 1000), "en")).toContain("90.00")
  })
})

describe("outstanding and request keys", () => {
  it("shows the server outstanding even when the ledger page has no payment for a partly paid charge", () => {
    // The page holds no payment for this charge, so only the server field can say 30.00 is owed.
    const partlyPaid = { ...CHARGE_DTO, outstandingPiastres: 3000 }
    const client = new QueryClient()
    const html = renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <PaymentForm
          locale="en"
          clinicId={CLINIC}
          patientId={PATIENT}
          mintKey={() => "key-1"}
          profile={PROFILE}
          ledger={{ ...ledgerWith(3000), charges: [partlyPaid], payments: [] }}
          onSaved={() => undefined}
        />
      </QueryClientProvider>,
    )
    expect(html).toContain(formatEgp(3000, "en"))
    expect(html).not.toContain(formatEgp(7000, "en"))
  })

  it("keys the billing screen by clinic and patient so a new patient starts clean", () => {
    const base = {
      membership: { clinicId: CLINIC, role: "accountant" as const },
      clinicId: CLINIC,
    }
    expect(patientBillingKey({ ...base, patientId: PATIENT })).not.toBe(
      patientBillingKey({
        ...base,
        patientId: "0195f2a0-6c1d-7a00-8000-0000000000e2",
      }),
    )
    expect(patientBillingKey({ ...base, patientId: PATIENT })).toBe(
      patientBillingKey({ ...base, patientId: PATIENT }),
    )
  })

  it("says when a payment is more than what is left, and keeps the general text otherwise", () => {
    const conflict = (details?: { path: string; code: string }[]) =>
      new ApiError(409, "CONFLICT", "errors.conflict", details)
    const tooMuch = conflict([
      { path: "body.amountPiastres", code: "exceeds_outstanding" },
    ])
    expect(billingErrorText(tooMuch, "ar")).toBe(
      "المبلغ أكبر من المتبقي على هذه الرسوم. اكتب المتبقي أو أقل",
    )
    expect(billingErrorText(tooMuch, "en")).toBe(
      "The amount is more than what is left on this charge. Enter what is left or less",
    )
    expect(billingErrorText(conflict(), "ar")).toBe(
      translate("ar", "errors.conflict"),
    )
  })

  it("reuses the key for a retry of the same payload and mints a fresh one when it changes", () => {
    let counter = 0
    const mint = () => `key-${++counter}`
    const first = nextIntentKey(null, '{"amount":1000}', mint)
    const retry = nextIntentKey(first, '{"amount":1000}', mint)
    const changed = nextIntentKey(retry, '{"amount":2000}', mint)
    expect(retry.key).toBe(first.key)
    expect(changed.key).not.toBe(first.key)
  })
})

describe("payment button", () => {
  it.each([
    ["ar", "تسجيل رسوم بمبلغ", "تسجيل الرسوم"],
    ["en", "Record charge of", "Record charge"],
  ] as const)("names the fee action and amount in %s", (locale, of, bare) => {
    expect(
      renderToStaticMarkup(<ChargeLabel locale={locale} piastres={15_000} />),
    ).toBe(`${of}<bdi dir="ltr">${formatEgp(15_000, locale)}</bdi>`)
    expect(
      renderToStaticMarkup(<ChargeLabel locale={locale} piastres={null} />),
    ).toBe(bare)
  })

  it.each([
    ["ar", "تسجيل دفعة بمبلغ", "تسجيل دفعة"],
    ["en", "Record payment of", "Record payment"],
  ] as const)("names the action and the amount in %s", (locale, of, bare) => {
    const withAmount = renderToStaticMarkup(
      <PaymentLabel locale={locale} piastres={15_000} />,
    )
    expect(withAmount).toBe(
      `${of}<bdi dir="ltr">${formatEgp(15_000, locale)}</bdi>`,
    )
    expect(
      renderToStaticMarkup(<PaymentLabel locale={locale} piastres={null} />),
    ).toBe(bare)
  })
})

describe("billing roles", () => {
  it("lets owner and accountant correct, and not secretary or doctor", () => {
    expect(canCorrectBilling("owner")).toBe(true)
    expect(canCorrectBilling("accountant")).toBe(true)
    expect(canCorrectBilling("secretary")).toBe(false)
    expect(canCorrectBilling("doctor")).toBe(false)
  })

  it("shows the refund action to an owner but not to a secretary", () => {
    expect(render("owner")).toContain(">استرداد</button>")
    expect(render("secretary")).not.toContain(">استرداد</button>")
  })

  it("shows a signed negative balance and the ledger for accountant", () => {
    const markup = render("accountant", -1000)
    expect(markup).toContain("10.00")
    expect(markup).toContain('dir="ltr"')
  })

  it("makes zero ledger requests for a doctor", () => {
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response("{}"),
    )
    vi.stubGlobal("fetch", fetchMock)
    const markup = render("doctor")
    expect(canReadBilling("doctor")).toBe(false)
    expect(markup).toContain("ليس لديك صلاحية")
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe("printable receipt", () => {
  const RECEIPT: Receipt = {
    patientName: "مريض تجريبي أ",
    serviceNameAr: "كشف",
    payment: PAYMENT_DTO,
  }

  it("prints the clinic, branch, receipt number and original and refunded amounts in Arabic", () => {
    const markup = renderToStaticMarkup(
      <ReceiptPrint
        locale="ar"
        clinicName="عيادة تجريبية"
        branch={{
          name: "فرع المعادي",
          address: "شارع 9",
          phone: "+201001234567",
        }}
        receipt={RECEIPT}
        onPrint={() => undefined}
      />,
    )
    expect(markup).toContain('lang="ar" dir="rtl"')
    expect(markup).toContain("عيادة تجريبية")
    expect(markup).toContain("فرع المعادي")
    expect(markup).toContain(`dir="ltr">R-ABCDEFGHJKLM<`)
    expect(markup).toContain("40.00")
    expect(markup).toContain("20.00")
    expect(markup).toContain("body * { visibility: hidden")
    expect(markup).toContain(".receipt, .receipt * { visibility: visible")
  })

  it("never prints the payment reference", () => {
    const markup = renderToStaticMarkup(
      <ReceiptPrint
        locale="ar"
        clinicName="عيادة تجريبية"
        branch={null}
        receipt={RECEIPT}
        onPrint={() => undefined}
      />,
    )
    expect(markup).not.toContain("REF-SECRET-123")
    expect(markup).toContain("print:hidden")
  })
})
