import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { prescriptionKey } from "../prescriptions/editor.tsx"
import { PatientHistory } from "./history.tsx"
import { historyKinds, mergeHistory } from "./model.ts"

const CLINIC = "018f0f0f-0000-7000-8000-00000000c001"
const PATIENT = "018f0f0f-0000-7000-8000-00000000c002"
const member = (role: "owner" | "doctor" | "nurse" | "secretary") => ({
  clinicId: CLINIC,
  clinicName: "عيادة تجريبية",
  role,
})
const at = (id: string, day: string) => ({
  id,
  at: `2026-12-${day}T08:00:00.000Z`,
})

describe("history sources by role", () => {
  it("never gives a doctor or nurse the payments", () => {
    expect(historyKinds(member("doctor"), CLINIC)).toEqual([
      "visits",
      "prescriptions",
      "files",
      "consents",
    ])
    expect(historyKinds(member("nurse"), CLINIC)).toEqual([
      "visits",
      "files",
      "consents",
    ])
  })

  it("gives the owner everything and the front desk only payments", () => {
    expect(historyKinds(member("owner"), CLINIC)).toContain("payments")
    expect(historyKinds(member("owner"), CLINIC)).toHaveLength(5)
    expect(historyKinds(member("secretary"), CLINIC)).toEqual(["payments"])
  })

  it("reads nothing without a membership in this clinic", () => {
    expect(historyKinds(null, CLINIC)).toEqual([])
    expect(historyKinds(member("owner"), PATIENT)).toEqual([])
  })
})

describe("history order", () => {
  it("sorts by date across sources", () => {
    const merged = mergeHistory([
      { entries: [at("a", "20"), at("b", "05")], hasMore: false },
      { entries: [at("c", "22"), at("d", "10")], hasMore: false },
    ])
    expect(merged.entries.map((entry) => entry.id)).toEqual([
      "c",
      "a",
      "d",
      "b",
    ])
    expect(merged.hasMore).toBe(false)
  })

  it("holds back rows older than a source that has older pages", () => {
    const merged = mergeHistory([
      { entries: [at("a", "20"), at("b", "15")], hasMore: true },
      { entries: [at("c", "22"), at("d", "10")], hasMore: false },
    ])
    expect(merged.entries.map((entry) => entry.id)).toEqual(["c", "a", "b"])
    expect(merged.hasMore).toBe(true)
  })
})

describe("history with a failed source", () => {
  it("shows the others and names the missing one", async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, retryOnMount: false } },
    })
    const seed = (kind: string, entries: unknown[]) =>
      client.setQueryData(["history", CLINIC, PATIENT, kind], {
        pages: [{ entries, hasMore: false }],
        pageParams: [1],
      })
    seed("visits", [])
    seed("consents", [
      {
        ...at("k", "20"),
        kind: "consents",
        consent: { id: "k", signedBy: "موقّع تجريبي", guardianName: null },
      },
    ])
    await client.prefetchQuery({
      queryKey: ["history", CLINIC, PATIENT, "files"],
      queryFn: () => Promise.reject(new Error("synthetic")),
    })
    const markup = renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <PatientHistory
          locale="ar"
          shell="app"
          clinicId={CLINIC}
          patientId={PATIENT}
          membership={member("nurse")}
        />
      </QueryClientProvider>,
    )
    expect(markup).toContain("جزء من السجل لم يتم تحميله")
    expect(markup).toContain("تحاليل وأشعة")
    expect(markup).toContain("موقّع تجريبي")
    expect(markup).not.toContain("مدفوعات")
  })
})

describe("history beside the visit being written", () => {
  it("repeats neither that visit nor its prescription", () => {
    const client = new QueryClient()
    const current = "018f0f0f-0000-7000-8000-00000000c003"
    for (const kind of ["visits", "files", "consents"])
      client.setQueryData(["history", CLINIC, PATIENT, kind], {
        pages: [
          {
            entries:
              kind === "visits"
                ? [
                    {
                      ...at(current, "20"),
                      kind: "visits",
                      visit: { id: current, chiefComplaint: "شكوى تجريبية" },
                    },
                  ]
                : [],
            hasMore: false,
          },
        ],
        pageParams: [1],
      })
    client.setQueryData(prescriptionKey(CLINIC, PATIENT, current), {
      visitAt: "2026-12-20T08:00:00.000Z",
      items: [{ drugNameAr: "دواء تجريبي" }],
    })
    const markup = renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <PatientHistory
          locale="ar"
          shell="app"
          clinicId={CLINIC}
          patientId={PATIENT}
          membership={member("doctor")}
          excludeVisitId={current}
        />
      </QueryClientProvider>,
    )
    expect(markup).not.toContain("شكوى تجريبية")
    expect(markup).not.toContain("دواء تجريبي")
    expect(markup).toContain("لا يوجد سجل بعد")
  })
})
