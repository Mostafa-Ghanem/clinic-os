import type { Appointment } from "@clinic-os/shared/appointments"
import type { ChargeDto } from "@clinic-os/shared/billing"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { ChargeForm, chargeableVisits, defaultVisitId } from "./page.tsx"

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

const charged = (appointmentId: string, voided = false) =>
  ({ appointmentId, voided }) as ChargeDto

describe("the visit a fee from the billing tab belongs to", () => {
  const rows = [
    visit("late", "11"),
    visit("gone", "08", "cancelled"),
    visit("missed", "08", "no_show"),
    visit("early", "09", "done"),
  ]

  it("is one of today's kept visits, the earliest without a fee", () => {
    const visits = chargeableVisits(rows)
    expect(visits.map((row) => row.id)).toEqual(["early", "late"])
    expect(defaultVisitId(visits, [])).toBe("early")
    expect(defaultVisitId(visits, [charged("early")])).toBe("late")
    expect(defaultVisitId(visits, [charged("early", true)])).toBe("early")
    expect(
      defaultVisitId(visits, [charged("early"), charged("late")]),
    ).toBeNull()
  })

  it("is chosen, with its service and price, before anything is typed", () => {
    const client = new QueryClient()
    client.setQueryData(["billing", CLINIC, "services"], {
      data: [{ id: SERVICE, nameAr: "كشف عام", pricePiastres: 15000 }],
    })
    const markup = renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <ChargeForm
          locale="en"
          clinicId={CLINIC}
          patientId={PATIENT}
          mintKey={() => "key"}
          onSaved={() => undefined}
          visits={{ state: "ready", rows: [visit("early", "09")], charges: [] }}
        />
      </QueryClientProvider>,
    )
    expect(markup).toContain('value="early" selected=""')
    expect(markup).toContain(`value="${SERVICE}" selected=""`)
    expect(markup).toContain("Record charge of")
  })
})
