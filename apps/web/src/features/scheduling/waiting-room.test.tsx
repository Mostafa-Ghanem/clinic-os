import type { AppointmentBookingOptions } from "@clinic-os/shared/appointments"
import type { WaitingRow } from "@clinic-os/shared/patient-records"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  activeBranchId,
  canViewWaitingRoom,
  connectWaitingStream,
  loadDayNames,
  parseWaitingSnapshot,
  rowsWithNames,
  unknownCodes,
  WaitingRoomPage,
  WaitingRoomView,
  type WaitingRowView,
  waitingStreamUrl,
} from "./waiting-room.tsx"

const CLINIC = "0195f2a0-6c1d-7a00-8000-0000000000c1"
const BRANCH_A = "0195f2a0-6c1d-7a00-8000-0000000000b1"
const BRANCH_B = "0195f2a0-6c1d-7a00-8000-0000000000b2"
const NOW = "2026-01-07T07:00:00.000Z"
const CODE = "ABCD0123EF45"
const NAME = "مريض تجريبي أ"

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

class FakeSource {
  static instances: FakeSource[] = []
  readyState = 0
  onerror: ((event: Event) => void) | null = null
  closeCalls = 0
  private readonly listeners = new Map<
    string,
    Array<(event: MessageEvent<string>) => void>
  >()

  readonly url: string

  constructor(url: string) {
    this.url = url
    FakeSource.instances.push(this)
  }

  addEventListener(
    type: string,
    listener: (event: MessageEvent<string>) => void,
  ): void {
    const list = this.listeners.get(type) ?? []
    list.push(listener)
    this.listeners.set(type, list)
  }

  emit(type: string, data = ""): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener(new MessageEvent<string>(type, { data }))
    }
  }

  fail(readyState: number): void {
    this.readyState = readyState
    this.onerror?.(new Event("error"))
  }

  close(): void {
    this.closeCalls += 1
    this.readyState = 2
  }
}

function snapshotData(rows: WaitingRow[]): string {
  return JSON.stringify({ data: rows })
}

const ARRIVED: WaitingRow = {
  position: 1,
  bookingCode: CODE,
  status: "arrived",
}

describe("stream URL and branch choice", () => {
  it("builds a relative same-origin URL with the selected branch and date", () => {
    const url = waitingStreamUrl(CLINIC, BRANCH_A, "2026-01-07")
    expect(url.startsWith("/v1/clinics/")).toBe(true)
    expect(url).toContain(CLINIC)
    expect(url).toContain(`branchId=${BRANCH_A}`)
    expect(url).toContain("date=2026-01-07")
  })

  it("chooses the first active branch by id and keeps a still-active choice", () => {
    const data: AppointmentBookingOptions["data"] = {
      branches: [
        { id: BRANCH_B, name: "ب" },
        { id: BRANCH_A, name: "أ" },
      ],
      providers: [],
      services: [],
      rooms: [],
    }
    expect(activeBranchId(data, null)).toBe(BRANCH_A)
    expect(activeBranchId(data, BRANCH_B)).toBe(BRANCH_B)
    expect(activeBranchId(data, "0195f2a0-6c1d-7a00-8000-0000000000ff")).toBe(
      BRANCH_A,
    )
  })
})

describe("snapshot parsing and name join", () => {
  it("accepts the shared snapshot and rejects an extra patientName field", () => {
    expect(parseWaitingSnapshot(snapshotData([ARRIVED]))).toEqual([ARRIVED])
    expect(
      parseWaitingSnapshot(
        JSON.stringify({
          data: [{ ...ARRIVED, patientName: NAME }],
        }),
      ),
    ).toBeNull()
    expect(parseWaitingSnapshot("not json")).toBeNull()
  })

  it("keeps a row with a null name until the name arrives", () => {
    const names = new Map<string, string>()
    expect(rowsWithNames([ARRIVED], names)).toEqual([
      { position: 1, bookingCode: CODE, status: "arrived", patientName: null },
    ])
    expect(unknownCodes([ARRIVED], names)).toEqual([CODE])
    expect(unknownCodes([ARRIVED], new Map([[CODE, NAME]]))).toEqual([])
  })

  it("loads every page of names for the branch and day", async () => {
    const page = (n: number, total: number, code: string | null) => ({
      data:
        code === null
          ? []
          : [
              {
                id: `0195f2a0-6c1d-7a00-8000-00000000010${n}`,
                patientId: "0195f2a0-6c1d-7a00-8000-0000000000e1",
                patientName: NAME,
                providerId: "0195f2a0-6c1d-7a00-8000-0000000000a1",
                branchId: BRANCH_A,
                serviceId: "0195f2a0-6c1d-7a00-8000-0000000000d1",
                roomId: null,
                startsAt: NOW,
                endsAt: "2026-01-07T07:30:00.000Z",
                status: "arrived",
                source: "phone",
                bookingCode: code,
                notes: null,
                createdAt: NOW,
                updatedAt: NOW,
              },
            ],
      page: n,
      pageSize: 1,
      total,
    })
    const responses = [page(1, 2, CODE), page(2, 2, "ZXCV0123EF45")]
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response(JSON.stringify(responses.shift()), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    )
    vi.stubGlobal("fetch", fetchMock)

    const names = await loadDayNames(CLINIC, BRANCH_A, "2026-01-07")

    expect(names.get(CODE)).toBe(NAME)
    expect(names.size).toBe(2)
    const url = new URL(String(fetchMock.mock.calls[0]?.[0]), "https://x.test")
    expect(url.searchParams.get("branchId")).toBe(BRANCH_A)
    expect(url.searchParams.get("date")).toBe("2026-01-07")
  })
})

describe("stream lifecycle", () => {
  it("emits live rows from a valid snapshot", () => {
    FakeSource.instances = []
    const phases: string[] = []
    connectWaitingStream(
      "/v1/clinics/x/waiting-room/stream?branchId=b&date=d",
      { onPhase: (phase) => phases.push(phase) },
      FakeSource,
    )
    const source = FakeSource.instances[0]
    source?.emit("snapshot", snapshotData([ARRIVED]))
    expect(phases).toEqual(["live"])
  })

  it("ignores a delayed snapshot after switching away from the old stream", () => {
    FakeSource.instances = []
    const phases: string[] = []
    const first = connectWaitingStream(
      "/old",
      { onPhase: (phase) => phases.push(phase) },
      FakeSource,
    )
    first.close()
    const old = FakeSource.instances[0]
    old?.emit("snapshot", snapshotData([ARRIVED]))
    expect(phases).toEqual([])
    expect(old?.closeCalls).toBe(1)
  })

  it("clears rows, reports invalid data and closes on a malformed snapshot", () => {
    FakeSource.instances = []
    const phases: string[] = []
    connectWaitingStream(
      "/s",
      { onPhase: (phase) => phases.push(phase) },
      FakeSource,
    )
    const source = FakeSource.instances[0]
    source?.emit("snapshot", JSON.stringify({ data: [{ position: 0 }] }))
    expect(phases).toEqual(["invalid"])
    expect(source?.closeCalls).toBe(1)
  })

  it("clears rows and closes on revoked", () => {
    FakeSource.instances = []
    const phases: string[] = []
    connectWaitingStream(
      "/s",
      { onPhase: (phase) => phases.push(phase) },
      FakeSource,
    )
    const source = FakeSource.instances[0]
    source?.emit("revoked", "{}")
    expect(phases).toEqual(["revoked"])
    expect(source?.closeCalls).toBe(1)
  })

  it("shows reconnecting while the browser retries, and closed only when it gives up", () => {
    FakeSource.instances = []
    const phases: string[] = []
    connectWaitingStream(
      "/s",
      { onPhase: (phase) => phases.push(phase) },
      FakeSource,
    )
    const source = FakeSource.instances[0]
    source?.fail(0)
    expect(phases).toEqual(["reconnecting"])
    expect(source?.closeCalls).toBe(0)
    source?.fail(2)
    expect(phases).toEqual(["reconnecting", "closed"])
    expect(source?.closeCalls).toBe(1)
  })

  it("closes once on unmount and ignores later events", () => {
    FakeSource.instances = []
    const phases: string[] = []
    const stream = connectWaitingStream(
      "/s",
      { onPhase: (phase) => phases.push(phase) },
      FakeSource,
    )
    const source = FakeSource.instances[0]
    stream.close()
    stream.close()
    source?.emit("snapshot", snapshotData([ARRIVED]))
    expect(source?.closeCalls).toBe(1)
    expect(phases).toEqual([])
  })
})

describe("waiting room rendering", () => {
  function view(
    phase: "live" | "reconnecting" | "revoked" | "closed",
    rows: WaitingRowView[],
  ): string {
    return renderToStaticMarkup(
      <WaitingRoomView
        locale="ar"
        phase={phase}
        rows={rows}
        onRetry={() => undefined}
        controls={null}
      />,
    )
  }

  it("renders position 1, the name, the LTR code and وصل", () => {
    const markup = view("live", [
      { position: 1, bookingCode: CODE, status: "arrived", patientName: NAME },
    ])
    expect(markup).toContain(">1<")
    expect(markup).toContain(NAME)
    expect(markup).toContain(`dir="ltr">${CODE}<`)
    expect(markup).toContain(">وصل<")
  })

  it("still renders the code and status when the name request failed", () => {
    const markup = view("live", [
      { position: 1, bookingCode: CODE, status: "in_room", patientName: null },
    ])
    expect(markup).toContain(`dir="ltr">${CODE}<`)
    expect(markup).toContain(">داخل الكشف<")
  })

  it("shows the empty state for an empty live snapshot", () => {
    expect(view("live", [])).toContain(">لا توجد نتائج<")
  })

  it("shows the reconnecting label and no stale rows", () => {
    const markup = view("reconnecting", [])
    expect(markup).toContain(">جارٍ إعادة الاتصال<")
    expect(markup).not.toContain(CODE)
  })

  it("shows forbidden and no retry on revoked", () => {
    const markup = view("revoked", [])
    expect(markup).toContain("ليس لديك صلاحية")
    expect(markup).not.toContain(">إعادة المحاولة<")
  })

  it("offers retry after the browser gives up", () => {
    expect(view("closed", [])).toContain(">إعادة المحاولة<")
  })
})

describe("page guards", () => {
  it("makes zero requests without a membership or with a foreign clinic", () => {
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response("{}", { status: 200 }),
    )
    vi.stubGlobal("fetch", fetchMock)
    for (const membership of [
      null,
      { clinicId: BRANCH_A, role: "secretary" as const },
    ]) {
      renderToStaticMarkup(
        <QueryClientProvider client={new QueryClient()}>
          <WaitingRoomPage
            locale="ar"
            membership={membership}
            clinicId={CLINIC}
            now={NOW}
          />
        </QueryClientProvider>,
      )
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("denies accountants without appointments:read", () => {
    expect(canViewWaitingRoom("accountant")).toBe(false)
    expect(canViewWaitingRoom("nurse")).toBe(true)
    const markup = renderToStaticMarkup(
      <QueryClientProvider client={new QueryClient()}>
        <WaitingRoomPage
          locale="ar"
          membership={{ clinicId: CLINIC, role: "accountant" }}
          clinicId={CLINIC}
          now={NOW}
        />
      </QueryClientProvider>,
    )
    expect(markup).toContain("ليس لديك صلاحية")
  })
})
