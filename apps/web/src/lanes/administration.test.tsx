import { createRootRoute } from "@tanstack/react-router"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  buildAdministrationRoutes,
  createLiveAdministrationGateway,
  laneNav,
} from "./administration.tsx"

const CLINIC = "11111111-1111-7111-8111-111111111111"
const BRANCH = "22222222-2222-7222-8222-222222222222"
const ROOM = "44444444-4444-7444-8444-444444444444"

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  })
}

function recordedCalls(fetchMock: ReturnType<typeof vi.fn>) {
  return fetchMock.mock.calls.map((call: unknown[]) => {
    const [path, init] = call as [string, RequestInit | undefined]
    return { path, init: init ?? {} }
  })
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe("live administration gateway", () => {
  it("saves the clinic profile name through a real PATCH request", async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ data: {} }))
    vi.stubGlobal("fetch", fetchMock)

    await createLiveAdministrationGateway().renameClinic(CLINIC, {
      name: "عيادة الاختبار",
    })

    const calls = recordedCalls(fetchMock)
    expect(calls).toHaveLength(1)
    expect(calls[0]?.path).toBe(`/v1/clinics/${CLINIC}/settings`)
    expect(calls[0]?.init.method).toBe("PATCH")
    expect(calls[0]?.init.body).toBe(JSON.stringify({ name: "عيادة الاختبار" }))
  })

  it("clears a branch phone by sending null through a real PATCH request", async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ data: {} }))
    vi.stubGlobal("fetch", fetchMock)

    await createLiveAdministrationGateway().patchBranch(CLINIC, BRANCH, {
      phone: null,
    })

    const calls = recordedCalls(fetchMock)
    expect(calls).toHaveLength(1)
    expect(calls[0]?.path).toBe(`/v1/clinics/${CLINIC}/branches/${BRANCH}`)
    expect(calls[0]?.init.method).toBe("PATCH")
    expect(calls[0]?.init.body).toBe(JSON.stringify({ phone: null }))
  })

  it("sends room and provider writes to their live routes", async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ data: {} }))
    vi.stubGlobal("fetch", fetchMock)
    const gateway = createLiveAdministrationGateway()

    await gateway.createRoom(CLINIC, {
      branchId: BRANCH,
      name: "غرفة 2",
      kind: "procedure",
    })
    await gateway.patchRoom(CLINIC, ROOM, { kind: "other" })
    await gateway.patchProvider(CLINIC, ROOM, { licenseNo: null })

    const calls = recordedCalls(fetchMock)
    expect(calls.map((call) => `${call.init.method} ${call.path}`)).toEqual([
      `POST /v1/clinics/${CLINIC}/rooms`,
      `PATCH /v1/clinics/${CLINIC}/rooms/${ROOM}`,
      `PATCH /v1/clinics/${CLINIC}/providers/${ROOM}`,
    ])
  })

  it("reads the profile and rooms from the live endpoints", async () => {
    const fetchMock = vi.fn(async (path: string) => {
      if (path.endsWith("/profile")) {
        return jsonResponse({
          data: {
            clinic: { id: CLINIC, name: "عيادة" },
            branches: [
              { id: BRANCH, name: "الفرع", address: null, phone: null },
            ],
            providers: [],
          },
        })
      }
      return jsonResponse({
        data: {
          clinic: { id: CLINIC, name: "عيادة" },
          branches: [],
          rooms: [
            {
              id: ROOM,
              branchId: BRANCH,
              name: "غرفة 1",
              kind: "consultation",
            },
          ],
        },
      })
    })
    vi.stubGlobal("fetch", fetchMock)

    const snapshot =
      await createLiveAdministrationGateway().readSettings(CLINIC)

    expect(snapshot.profile.branches[0]?.name).toBe("الفرع")
    expect(snapshot.rooms).toEqual([
      { id: ROOM, branchId: BRANCH, name: "غرفة 1", kind: "consultation" },
    ])
  })
})

describe("administration lane registration", () => {
  it("registers the settings, numbers, hours, staff, audit, account and registration routes", () => {
    const routes = buildAdministrationRoutes(createRootRoute())
    expect(routes).toHaveLength(10)
  })

  it("shows the settings link only to the owner", () => {
    const owner = laneNav("ar", { clinicId: CLINIC, role: "owner" })
    const secretary = laneNav("ar", { clinicId: CLINIC, role: "secretary" })
    expect(owner.some((link) => link.href.endsWith("/settings"))).toBe(true)
    expect(secretary.some((link) => link.href.endsWith("/settings"))).toBe(
      false,
    )
  })
})
