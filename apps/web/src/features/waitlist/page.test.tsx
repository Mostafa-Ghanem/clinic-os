import type { WaitlistEntry } from "@clinic-os/shared/waitlist"
import { describe, expect, it } from "vitest"
import { laneNav } from "../../lanes/scheduling.tsx"
import {
  APP_CLINIC,
  renderApp,
  routeExists,
  signedInClient,
} from "../../test-app.tsx"
import { lastAllowedDay } from "./add-form.tsx"

const PATH = `/reception/clinics/${APP_CLINIC}/waitlist`
const NAME = "مريض تجريبي"

function entry(
  status: WaitlistEntry["status"],
  sendStatus: "sent" | "failed" | null,
): WaitlistEntry {
  return {
    id: "018f0f0f-0000-7000-8000-00000000a001",
    patientId: "018f0f0f-0000-7000-8000-00000000a002",
    patientName: NAME,
    providerId: "018f0f0f-0000-7000-8000-00000000a003",
    branchId: "018f0f0f-0000-7000-8000-00000000a004",
    serviceId: "018f0f0f-0000-7000-8000-00000000a005",
    dateFrom: "2026-01-07",
    dateTo: "2026-01-20",
    status,
    createdAt: "2026-01-07T07:00:00.000Z",
    offer:
      sendStatus === null
        ? null
        : {
            startsAt: "2026-01-08T07:00:00.000Z",
            expiresAt: "2026-01-07T12:00:00.000Z",
            status: "pending",
            sendStatus,
          },
  }
}

function clientWith(
  role: "secretary" | "nurse",
  entries: readonly WaitlistEntry[],
) {
  const client = signedInClient(role)
  client.setQueryData(["appointments", APP_CLINIC, "options"], {
    data: { branches: [], providers: [], services: [], rooms: [] },
  })
  client.setQueryData(["waitlist", APP_CLINIC, 1], {
    data: entries,
    page: 1,
    pageSize: 20,
    total: entries.length,
  })
  return client
}

describe("waiting list page", () => {
  it("is a real route with one heading, linked between waiting and cashbox", async () => {
    expect(routeExists(PATH)).toBe(true)
    const markup = await renderApp(PATH, clientWith("secretary", []))
    expect(markup.match(/<h1[ >]/g)).toHaveLength(1)
    expect(markup).toContain(">طلبات موعد أقرب</h1>")
    expect(markup).toContain("لا أحد في القائمة")
    const link = laneNav("ar", { clinicId: APP_CLINIC, role: "secretary" })
    expect(link.find((entry) => entry.href === PATH)).toMatchObject({
      group: "daily",
      order: 4.5,
    })
  })

  it("tells reception to call when the message failed", async () => {
    const markup = await renderApp(
      PATH,
      clientWith("secretary", [entry("offered", "failed")]),
    )
    expect(markup).toContain("اتصل بالمريض")
    expect(markup).toContain(">أزل من القائمة</button>")
  })

  it("lets a role that only reads see the list and change nothing", async () => {
    const markup = await renderApp(
      PATH,
      clientWith("nurse", [entry("waiting", null)]),
    )
    expect(markup).toContain(NAME)
    expect(markup).not.toContain("أزل من القائمة")
    expect(markup).not.toContain("أضف مريضًا")
  })

  it("keeps the range within ninety days", () => {
    expect(lastAllowedDay("2026-01-01")).toBe("2026-04-01")
    expect(lastAllowedDay("")).toBe("")
  })
})
