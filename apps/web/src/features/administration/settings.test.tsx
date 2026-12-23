import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, describe, expect, it, vi } from "vitest"
import { ApiError } from "../../lib/client.ts"
import {
  type AdministrationGateway,
  AdministrationSettings,
  buildBranchPatch,
  buildProviderPatch,
  buildRoomPatch,
  buildServiceProviderPatch,
  createMockSettingsGateway,
  createSaveGate,
  loadErrorKey,
  runSave,
  type SettingsSnapshot,
  settingsQueryKey,
} from "./settings.tsx"

const CLINIC = "11111111-1111-7111-8111-111111111111"
const OTHER_CLINIC = "33333333-3333-7333-8333-333333333333"
const BRANCH = "22222222-2222-7222-8222-222222222222"
const ROOM = "44444444-4444-7444-8444-444444444444"
const DOCTOR = "55555555-5555-7555-8555-555555555555"
const SERVICE = "66666666-6666-7666-8666-666666666666"
const T = "2026-01-07T09:00:00.000Z"

const snapshot: SettingsSnapshot = {
  profile: {
    clinic: { id: CLINIC, name: "عيادة تجريبية" },
    branches: [
      {
        id: BRANCH,
        name: "الفرع الرئيسي",
        address: null,
        phone: "+201012345678",
      },
    ],
    providers: [
      {
        id: DOCTOR,
        displayName: "د. تجريبي",
        specialtyCode: "SYN-1",
        licenseNo: "LIC-SYN-1",
      },
    ],
  },
  rooms: [{ id: ROOM, branchId: BRANCH, name: "غرفة 1", kind: "consultation" }],
  services: [
    {
      id: SERVICE,
      nameAr: "كشف عام",
      nameEn: null,
      kind: "consultation",
      durationMin: 15,
      pricePiastres: 10000,
      onlineVisible: true,
      providerIds: [],
      createdAt: T,
      updatedAt: T,
    },
  ],
}

function spyGateway(): AdministrationGateway {
  return {
    readSettings: vi.fn(async () => ({
      profile: snapshot.profile,
      rooms: snapshot.rooms,
    })),
    listServices: vi.fn(async () => snapshot.services),
    renameClinic: vi.fn(async () => undefined),
    createBranch: vi.fn(async () => undefined),
    patchBranch: vi.fn(async () => undefined),
    createRoom: vi.fn(async () => undefined),
    patchRoom: vi.fn(async () => undefined),
    patchProvider: vi.fn(async () => undefined),
    patchServiceProviders: vi.fn(async () => undefined),
  }
}

function clientWith(data: SettingsSnapshot | null): QueryClient {
  const client = new QueryClient()
  if (data !== null) client.setQueryData(settingsQueryKey(CLINIC), data)
  return client
}

function renderFor(
  role: "owner" | "secretary",
  client: QueryClient,
  gateway: AdministrationGateway,
  locale: "ar" | "en" = "ar",
) {
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <AdministrationSettings
        locale={locale}
        clinicId={CLINIC}
        role={role}
        gateway={gateway}
      />
    </QueryClientProvider>,
  )
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe("owner settings screen (SSR)", () => {
  it("shows the license field, Arabic RTL, and the clinic name", () => {
    const gateway = spyGateway()
    const markup = renderFor("owner", clientWith(snapshot), gateway)
    expect(markup).toContain('lang="ar" dir="rtl"')
    expect(markup).toContain("عيادة تجريبية")
    expect(markup).toContain(">رقم الترخيص</label>")
    expect(markup).toContain("كل الأطباء")
    expect(markup).toContain("الخدمات والأطباء")
  })

  it("keeps the phone and license fields in an LTR island", () => {
    const markup = renderFor("owner", clientWith(snapshot), spyGateway())
    expect(markup).toContain('dir="ltr"')
    expect(markup).toContain('value="LIC-SYN-1"')
  })

  it("shows the owner-only notice and makes no API call for a secretary", () => {
    const gateway = spyGateway()
    const markup = renderFor("secretary", clientWith(snapshot), gateway)
    expect(markup).toContain("هذه الشاشة للمالك فقط")
    expect(markup).not.toContain("رقم الترخيص")
    expect(gateway.readSettings).not.toHaveBeenCalled()
    expect(gateway.listServices).not.toHaveBeenCalled()
  })

  it("shows a loading state while settings are not cached", () => {
    const gateway = spyGateway()
    const markup = renderFor("owner", clientWith(null), gateway)
    expect(markup).toContain("جارٍ التحميل")
    expect(gateway.readSettings).not.toHaveBeenCalled()
  })

  it("renders English with LTR direction", () => {
    const markup = renderFor("owner", clientWith(snapshot), spyGateway(), "en")
    expect(markup).toContain('lang="en" dir="ltr"')
    expect(markup).toContain("Clinic settings")
  })
})

describe("load error mapping", () => {
  it("maps an API error to its message key", () => {
    expect(
      loadErrorKey(new ApiError(403, "FORBIDDEN", "errors.forbidden")),
    ).toBe("errors.forbidden")
  })

  it("maps any other failure to the generic internal message", () => {
    expect(loadErrorKey(new Error("raw detail"))).toBe("errors.internal")
  })
})

describe("payload builders", () => {
  it("sends an empty array for all doctors", () => {
    expect(buildServiceProviderPatch({ mode: "all" })).toEqual({
      providerIds: [],
    })
  })

  it("sends exactly the named doctor IDs", () => {
    expect(
      buildServiceProviderPatch({ mode: "named", providerIds: [DOCTOR] }),
    ).toEqual({ providerIds: [DOCTOR] })
  })

  it("sends nothing for named doctors with none selected", () => {
    expect(
      buildServiceProviderPatch({ mode: "named", providerIds: [] }),
    ).toBeNull()
  })

  it("omits branchId from a room patch and rejects an empty patch", () => {
    const patch = buildRoomPatch("غرفة 2", "procedure")
    expect(patch).toEqual({ name: "غرفة 2", kind: "procedure" })
    expect(patch).not.toHaveProperty("branchId")
    expect(buildRoomPatch("   ", "other")).toBeNull()
  })

  it("sends empty provider codes as null and keeps the display name", () => {
    expect(buildProviderPatch("د. تجريبي", "  ", "")).toEqual({
      displayName: "د. تجريبي",
      specialtyCode: null,
      licenseNo: null,
    })
  })
})

describe("save and refresh behaviour", () => {
  it("refreshes only the selected clinic keys after success", async () => {
    const client = clientWith(snapshot)
    const invalidate = vi.spyOn(client, "invalidateQueries")
    const outcome = await runSave(client, CLINIC, async () => undefined)
    expect(outcome).toEqual({ status: "saved" })
    const keys = invalidate.mock.calls.map(([filter]) => filter?.queryKey)
    expect(keys).toEqual([
      ["administration", "settings", CLINIC],
      ["administration", "schedule", CLINIC],
    ])
  })

  it("keeps the edits and does not mark success on a 409", async () => {
    const client = clientWith(snapshot)
    const invalidate = vi.spyOn(client, "invalidateQueries")
    const outcome = await runSave(client, CLINIC, async () => {
      throw new ApiError(409, "CONFLICT", "errors.conflict")
    })
    expect(outcome).toEqual({ status: "failed", messageKey: "errors.conflict" })
    expect(invalidate).not.toHaveBeenCalled()
  })

  it("a mock create refreshes only the selected clinic", async () => {
    const client = clientWith(snapshot)
    const invalidate = vi.spyOn(client, "invalidateQueries")
    const gateway = createMockSettingsGateway(
      async () => [],
      async () => undefined,
    )
    await runSave(client, CLINIC, () =>
      gateway.createBranch(CLINIC, { name: "فرع جديد" }),
    )
    const keys = invalidate.mock.calls.map(([filter]) => filter?.queryKey)
    expect(keys.every((key) => key?.includes(CLINIC))).toBe(true)
    expect(keys.some((key) => key?.includes(OTHER_CLINIC))).toBe(false)
  })

  it("rejects a second save while one is pending without calling it", async () => {
    const gate = createSaveGate()
    let release: () => void = () => undefined
    const first = gate.run(
      () =>
        new Promise((resolve) => {
          release = () => resolve({ status: "saved" })
        }),
    )
    const action = vi.fn(async () => ({ status: "saved" as const }))
    const second = await gate.run(action)
    expect(second).toEqual({ status: "busy" })
    expect(action).not.toHaveBeenCalled()
    release()
    await expect(first).resolves.toEqual({ status: "saved" })
  })

  it("sends null when clearing branch address or phone in buildBranchPatch", () => {
    expect(buildBranchPatch("فرع تجريبي", "", "   ")).toEqual({
      name: "فرع تجريبي",
      address: null,
      phone: null,
    })
  })
})
