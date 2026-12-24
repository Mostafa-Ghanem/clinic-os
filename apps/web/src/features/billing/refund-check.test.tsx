import type { PaymentDto } from "@clinic-os/shared/billing"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { CorrectionPanel } from "./page.tsx"

const CLINIC = "0195f2a0-6c1d-7a00-8000-0000000000c1"
const PATIENT = "0195f2a0-6c1d-7a00-8000-0000000000e1"
const payment = {
  id: "pay",
  branchId: "branch",
  method: "card",
  amountPiastres: 10000,
  // What a ledger read before a lost reply still says.
  refundedPiastres: 0,
} as PaymentDto

function panel(client: QueryClient) {
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <CorrectionPanel
        locale="en"
        clinicId={CLINIC}
        patientId={PATIENT}
        mintKey={() => "key"}
        target={{ kind: "refund", payment }}
        onSaved={() => undefined}
      />
    </QueryClientProvider>,
  )
}

describe("a refund", () => {
  it("shows what the server says was already refunded", () => {
    const client = new QueryClient()
    client.setQueryData(["billing", CLINIC, "refund-check", PATIENT, "pay"], {
      payment: { ...payment, refundedPiastres: 5000 },
    })
    const markup = panel(client)
    expect(markup).toContain("Already refunded from this payment")
    expect(markup).toContain("50.00")
  })

  it("cannot start before that amount is known", () => {
    const markup = panel(new QueryClient())
    expect(markup).toContain("Checking what was already refunded")
    expect(markup).toMatch(/<button[^>]*disabled=""[^>]*>Refund</)
  })
})
