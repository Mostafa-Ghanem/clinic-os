import type { ChargeDto, PaymentDto } from "@clinic-os/shared/billing"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { CorrectionFacts, chargeTitle, PatientBilling } from "./page.tsx"

const CLINIC = "0195f2a0-6c1d-7a00-8000-0000000000c1"
const PATIENT = "0195f2a0-6c1d-7a00-8000-0000000000e1"
const SERVICE = "0195f2a0-6c1d-7a00-8000-0000000000d1"
const SERVICES = [{ id: SERVICE, nameAr: "كشف عام", nameEn: "Consultation" }]

const CHARGE = {
  id: "charge",
  serviceId: SERVICE,
  netPiastres: 15000,
  amountPiastres: 15000,
  discountPiastres: 0,
  outstandingPiastres: 15000,
  voided: false,
  createdAt: "2026-01-07T07:00:00.000Z",
} as ChargeDto

const PAYMENT = {
  id: "payment",
  chargeId: "charge",
  receiptNo: "R-ABC",
  amountPiastres: 15000,
  refundedPiastres: 0,
  method: "card",
  createdAt: "2026-01-07T08:00:00.000Z",
} as PaymentDto

describe("telling one amount from another", () => {
  it("names a charge by its service, time and amount", () => {
    const title = chargeTitle(CHARGE, SERVICES, "en")
    expect(title).toContain("Consultation")
    expect(title).toContain("Jan 7, 2026")
    expect(title).toContain("150")
  })

  it("shows them on the charge rows", () => {
    const client = new QueryClient()
    client.setQueryData(["billing", CLINIC, "services"], { data: SERVICES })
    client.setQueryData(["billing", CLINIC, "ledger", PATIENT, 1], {
      balancePiastres: 15000,
      charges: [CHARGE],
      payments: [],
      page: 1,
      pageSize: 20,
    })
    const markup = renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <PatientBilling
          locale="en"
          membership={{ clinicId: CLINIC, role: "accountant" }}
          clinicId={CLINIC}
          patientId={PATIENT}
        />
      </QueryClientProvider>,
    )
    expect(markup).toContain("Consultation")
    expect(markup).toContain("Jan 7, 2026")
  })

  it("says what a refund or a void is about before it is confirmed", () => {
    const refund = renderToStaticMarkup(
      <CorrectionFacts
        locale="en"
        services={SERVICES}
        charge={CHARGE}
        payment={PAYMENT}
      />,
    )
    for (const text of ["Consultation", "Jan 7, 2026", "150", "R-ABC"]) {
      expect(refund).toContain(text)
    }
  })
})
