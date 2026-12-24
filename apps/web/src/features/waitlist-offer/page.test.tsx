import { QueryClient } from "@tanstack/react-query"
import { describe, expect, it } from "vitest"
import { renderApp } from "../../test-app.tsx"
import { answerSchema } from "./page.tsx"

const TOKEN = `0195f2a0-6c1d-7a00-8000-0000000000b1.0195f2a0-6c1d-7a00-8000-0000000000b2.${"A".repeat(43)}`

describe("public waiting-list answer", () => {
  it("shows one message without a link and offers no answer", async () => {
    const page = await renderApp("/waitlist", new QueryClient())
    expect(page.match(/<h1/g)).toHaveLength(1)
    expect(page).toContain("هذا الرابط لا يعمل")
    expect(page).not.toContain("أقبل هذا الموعد")
  })

  it("accepts only the two answers the server gives", () => {
    expect(answerSchema.parse({ outcome: "declined" })).toEqual({
      outcome: "declined",
    })
    expect(
      answerSchema.parse({
        outcome: "booked",
        bookingCode: "ABCDEF123456",
        startsAt: "2026-02-03T08:00:00.000Z",
        status: "booked",
        depositStatus: "pending",
      }),
    ).toMatchObject({ depositStatus: "pending" })
    expect(() => answerSchema.parse({ outcome: "booked", TOKEN })).toThrow()
  })
})
