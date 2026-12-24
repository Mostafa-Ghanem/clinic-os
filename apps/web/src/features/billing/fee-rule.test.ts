import type { ChargeDto, PaymentDto } from "@clinic-os/shared/billing"
import { describe, expect, it } from "vitest"
import { checkFee, defaultVisit, NO_VISIT } from "./fee-rule.ts"

const SERVICE = "exam"
// 01:00 on 8 January in Cairo.
const DAY = "2026-01-08"

function charge(over: Partial<ChargeDto> = {}): ChargeDto {
  return {
    id: "c",
    serviceId: SERVICE,
    appointmentId: null,
    createdAt: "2026-01-07T22:30:00.000Z",
    voided: false,
    netPiastres: 15000,
    outstandingPiastres: 15000,
    ...over,
  } as ChargeDto
}

const ledger = (...charges: ChargeDto[]) => ({
  charges,
  payments: [] as PaymentDto[],
  pageSize: 20,
  closedVisits: new Set<string>(),
})
const visit = { appointmentId: "v", serviceId: SERVICE, day: DAY }
const stateOf = (...charges: ChargeDto[]) =>
  checkFee(ledger(...charges), visit).state

describe("whether a fee may already be recorded", () => {
  it("counts the visit's own fee first", () => {
    expect(stateOf(charge({ appointmentId: "v" }))).toBe("recorded")
  })

  it("sends staff to check an unlinked fee, whatever day it was recorded", () => {
    // The same day, including a walk-in's fee taken before the visit existed.
    expect(stateOf(charge())).toBe("unlinked")
    // Days earlier, for a visit that was still to come.
    expect(stateOf(charge({ createdAt: "2025-12-01T08:00:00.000Z" }))).toBe(
      "unlinked",
    )
    // Another service, taken that day.
    expect(stateOf(charge({ serviceId: "other" }))).toBe("unlinked")
    expect(
      stateOf(
        charge({
          serviceId: "other",
          createdAt: "2025-12-01T08:00:00.000Z",
        }),
      ),
    ).toBe("none")
  })

  it("ignores a voided fee but not a refunded one", () => {
    expect(stateOf(charge({ voided: true }))).toBe("none")
    expect(stateOf(charge({ appointmentId: "v", voided: true }))).toBe("none")
    // A refund leaves the fee recorded, with money owing again.
    expect(
      stateOf(charge({ appointmentId: "v", outstandingPiastres: 15000 })),
    ).toBe("recorded")
  })

  it("does not take another visit's fee for this one", () => {
    expect(stateOf(charge({ appointmentId: "w" }))).toBe("none")
  })

  it("does not claim there is none when older fees are not shown", () => {
    expect(
      checkFee(
        { ...ledger(charge({ appointmentId: "w" })), pageSize: 1 },
        visit,
      ).state,
    ).toBe("unknown")
  })
})

describe("a fee left on a visit that was cancelled or missed", () => {
  const stranded = charge({ appointmentId: "w" })
  const paid = charge({ appointmentId: "w", outstandingPiastres: 0 })
  const refund = { chargeId: "c", refundedPiastres: 15000 } as PaymentDto

  // The server gives one list for both, so each status is named here.
  for (const status of ["cancelled", "no_show"]) {
    it(`is checked like an unlinked fee after a ${status} visit`, () => {
      const closedVisits = new Set(["w"])
      for (const fee of [stranded, paid]) {
        const found = { ...ledger(fee), closedVisits }
        expect(checkFee(found, visit).state).toBe("unlinked")
        // The account form before a visit is chosen.
        expect(checkFee(found, { ...visit, appointmentId: null }).state).toBe(
          "unlinked",
        )
        expect(defaultVisit([{ ...at, id: "v" }], [], found)).toBe("")
      }
    })
  }

  it("is let go once voided, or refunded with nothing left paid", () => {
    const closedVisits = new Set(["w"])
    const voided = charge({ appointmentId: "w", voided: true })
    expect(checkFee({ ...ledger(voided), closedVisits }, visit).state).toBe(
      "none",
    )
    expect(
      checkFee({ ...ledger(stranded), payments: [refund], closedVisits }, visit)
        .state,
    ).toBe("none")
    // Part of the money is still held.
    const partly = charge({ appointmentId: "w", outstandingPiastres: 5000 })
    expect(
      checkFee({ ...ledger(partly), payments: [refund], closedVisits }, visit)
        .state,
    ).toBe("unlinked")
  })

  it("follows the unlinked rule for another service on another day", () => {
    const old = charge({
      appointmentId: "w",
      serviceId: "other",
      createdAt: "2025-12-01T08:00:00.000Z",
    })
    const found = { ...ledger(old), closedVisits: new Set(["w"]) }
    expect(checkFee(found, visit).state).toBe("none")
  })

  it("is looked at when the visits could not be read", () => {
    const found = { ...ledger(stranded), closedVisits: null }
    expect(checkFee(found, visit).state).toBe("unlinked")
  })
})

const at = {
  id: "v",
  serviceId: SERVICE,
  startsAt: "2026-01-08T09:00:00.000Z",
}

describe("the visit the account form starts on", () => {
  const at = (id: string) => ({
    id,
    serviceId: SERVICE,
    startsAt: "2026-01-08T09:00:00.000Z",
  })
  const linked = (id: string) => charge({ id, appointmentId: id })

  it("is today's first visit with no fee", () => {
    expect(defaultVisit([at("a"), at("b")], [], ledger(linked("a")))).toBe("b")
  })

  it("is left to staff when an unlinked fee exists", () => {
    expect(defaultVisit([at("a")], [], ledger(charge()))).toBe("")
  })

  it("shows today's visit as recorded when all are", () => {
    expect(defaultVisit([at("a")], [], ledger(linked("a")))).toBe("a")
  })

  it("is left to staff when only a coming visit can take the fee", () => {
    expect(defaultVisit([], [at("later")], ledger())).toBe("")
    expect(defaultVisit([], [], ledger())).toBe(NO_VISIT)
  })
})
