import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { BookingConfirmation, type BookingSummary } from "./confirm.tsx"

const summary = (depositPiastres: number): BookingSummary => ({
  clinicName: "Synthetic Clinic",
  branchId: "branch",
  branchName: "Synthetic Branch",
  providerId: "provider",
  providerName: "Synthetic Doctor",
  serviceId: "service",
  serviceName: "Synthetic Service",
  durationMin: 30,
  pricePiastres: 10000,
  depositPiastres,
  startsAt: "2026-01-07T07:00:00.000Z",
})

const render = (piastres: number) =>
  renderToStaticMarkup(
    <BookingConfirmation
      locale="en"
      slug="synthetic-clinic"
      summary={summary(piastres)}
    />,
  )

describe("the deposit line of a booking", () => {
  it("is left out when there is no deposit", () => {
    expect(render(0)).not.toContain("Deposit")
    expect(render(2500)).toContain("Deposit")
  })
})
