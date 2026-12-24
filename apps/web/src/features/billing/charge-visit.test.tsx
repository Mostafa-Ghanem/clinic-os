import type { Appointment } from "@clinic-os/shared/appointments"
import type { ChargeDto } from "@clinic-os/shared/billing"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { ChargeForm, chargeableVisits } from "./page.tsx"

const CLINIC = "0195f2a0-6c1d-7a00-8000-0000000000c1"
const PATIENT = "0195f2a0-6c1d-7a00-8000-0000000000e1"
const SERVICE = "0195f2a0-6c1d-7a00-8000-0000000000d1"

function visit(id: string, hour: string, status = "arrived"): Appointment {
  return {
    id,
    serviceId: SERVICE,
    status,
    startsAt: `2026-01-07T${hour}:00:00.000Z`,
  } as Appointment
}

function form(charges: ChargeDto[]) {
  const client = new QueryClient()
  client.setQueryData(["billing", CLINIC, "services"], {
    data: [{ id: SERVICE, nameAr: "كشف عام", pricePiastres: 15000 }],
  })
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <ChargeForm
        locale="en"
        clinicId={CLINIC}
        patientId={PATIENT}
        mintKey={() => "key"}
        onSaved={() => undefined}
        ledger={{
          charges,
          payments: [],
          pageSize: 20,
          closedVisits: new Set<string>(),
        }}
        visits={{ state: "ready", rows: [visit("early", "09")], coming: [] }}
      />
    </QueryClientProvider>,
  )
}

const fee = (appointmentId: string | null) =>
  ({
    id: "fee",
    serviceId: SERVICE,
    appointmentId,
    voided: false,
    netPiastres: 15000,
    createdAt: "2026-01-01T09:00:00.000Z",
  }) as ChargeDto

const RECORD = /<button[^>]*type="submit"[^>]*>/

describe("the fee form on the billing tab", () => {
  it("offers only kept visits, earliest first", () => {
    const rows = [
      visit("late", "11"),
      visit("gone", "08", "cancelled"),
      visit("missed", "08", "no_show"),
      visit("early", "09", "done"),
    ]
    expect(chargeableVisits(rows).map((row) => row.id)).toEqual([
      "early",
      "late",
    ])
  })

  it("chooses today's visit with its service and price", () => {
    const markup = form([])
    expect(markup).toContain('value="early" selected=""')
    expect(markup).toContain(`value="${SERVICE}" selected=""`)
    expect(markup).toContain("Record charge of")
    expect(markup.match(RECORD)?.[0]).not.toContain('disabled=""')
  })

  it("preselects nothing when a fee has no visit link", () => {
    const markup = form([fee(null)])
    expect(markup).not.toContain('value="early" selected=""')
    expect(markup.match(RECORD)?.[0]).toContain('disabled=""')
  })

  it("shows a recorded visit as recorded and records nothing more", () => {
    const markup = form([fee("early")])
    expect(markup).toContain("The fee for this visit is already recorded")
    expect(markup.match(RECORD)?.[0]).toContain('disabled=""')
  })
})
