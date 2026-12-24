import type { Appointment } from "@clinic-os/shared/appointments"
import type { Ledger } from "@clinic-os/shared/billing"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { createLimiter, VisitDueTag, visitDue } from "./visit-payment.tsx"

const CLINIC = "0195f2a0-6c1d-7a00-8000-0000000000c1"
const VISIT = "0195f2a0-6c1d-7a00-8000-0000000000f1"
const PATIENT = "0195f2a0-6c1d-7a00-8000-0000000000e1"
// The visit starts at 01:00 on 8 January in Cairo, which is 7 January in UTC.
const DAY = { id: VISIT, startsAt: "2026-01-07T23:00:00.000Z" }

function ledger(
  balancePiastres: number,
  outstanding: number | null,
  pageSize = 20,
): Ledger {
  return {
    balancePiastres,
    charges:
      outstanding === null
        ? []
        : [
            {
              id: "charge",
              serviceId: "service",
              appointmentId: VISIT,
              amountPiastres: 40000,
              discountPiastres: 0,
              netPiastres: 40000,
              outstandingPiastres: outstanding,
              voided: false,
              createdAt: "2026-01-07T07:00:00.000Z",
            },
          ],
    payments: [],
    page: 1,
    pageSize,
    chargeTotal: 0,
    paymentTotal: 0,
  }
}

describe("what a finished visit still owes", () => {
  it("is the visit's unpaid fee, less money paid on account", () => {
    expect(visitDue(ledger(40000, 40000), DAY)).toMatchObject({
      state: "due",
      piastres: 40000,
      chargeId: "charge",
    })
    expect(visitDue(ledger(10000, 40000), DAY)).toMatchObject({
      piastres: 10000,
      chargePiastres: 10000,
    })
    expect(visitDue(ledger(0, 40000), DAY)).toEqual({ state: "paid" })
    expect(visitDue(ledger(0, 0), DAY)).toEqual({ state: "paid" })
  })

  it("never reads a missing fee as paid", () => {
    expect(visitDue(ledger(0, null), DAY)).toEqual({ state: "noCharge" })
    expect(visitDue(ledger(0, null, 0), DAY)).toEqual({ state: "unknown" })
  })

  it("does not claim a missing fee when an unlinked one was recorded that day", () => {
    const unlinked = (createdAt: string, voided = false): Ledger => {
      const base = ledger(15000, 15000)
      return {
        ...base,
        charges: base.charges.map((charge) => ({
          ...charge,
          appointmentId: null,
          createdAt,
          voided,
        })),
      }
    }
    expect(visitDue(unlinked("2026-01-07T22:30:00.000Z"), DAY)).toEqual({
      state: "unlinked",
    })
    // Another Cairo day, or a voided charge, is no fee for this visit.
    expect(visitDue(unlinked("2026-01-07T21:00:00.000Z"), DAY)).toEqual({
      state: "noCharge",
    })
    expect(visitDue(unlinked("2026-01-07T22:30:00.000Z", true), DAY)).toEqual({
      state: "noCharge",
    })
  })

  it("says it is loading before the ledger answers", () => {
    const markup = renderToStaticMarkup(
      <QueryClientProvider client={new QueryClient()}>
        <VisitDueTag
          locale="ar"
          clinicId={CLINIC}
          appointment={{ id: VISIT, patientId: PATIENT } as Appointment}
        />
      </QueryClientProvider>,
    )
    expect(markup).toContain("جارٍ تحميل المستحق")
    expect(markup).not.toContain("مدفوع")
  })

  it("reads a few ledgers at a time", async () => {
    const run = createLimiter(2)
    let running = 0
    let most = 0
    await Promise.all(
      Array.from({ length: 7 }, () =>
        run(async () => {
          running += 1
          most = Math.max(most, running)
          await Promise.resolve()
          running -= 1
        }),
      ),
    )
    expect(most).toBe(2)
  })
})
