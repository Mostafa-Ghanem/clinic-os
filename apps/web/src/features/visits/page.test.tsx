import { translate } from "@clinic-os/i18n"
import type { Visit } from "@clinic-os/shared/visits"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { StaffMembership } from "../../clinic-session.tsx"
import { ApiError } from "../../lib/client.ts"
import { searchIcdCodes } from "./api.ts"
import arMessages from "./ar.json" with { type: "json" }
import enMessages from "./en.json" with { type: "json" }
import {
  AUTOSAVE_IDLE_MS,
  canEditVisit,
  canStartVisit,
  createVisitAutosaveController,
  EMPTY_VITALS,
  resolveStartProviderId,
  shouldBlockInAppNavigation,
  VisitEditor,
  VisitsPage,
  visitDetailKey,
  visitsListKey,
  visitViewForMembership,
} from "./page.tsx"

const CLINIC = "0195f2a0-6c1d-7a00-8000-0000000000c1"
const CLINIC_B = "0195f2a0-6c1d-7a00-8000-0000000000c2"
const PATIENT_ID = "0195f2a0-6c1d-7a00-8000-0000000000e1"
const VISIT_ID = "0195f2a0-6c1d-7a00-8000-0000000000f1"
const PROVIDER_SELF = "0195f2a0-6c1d-7a00-8000-0000000000a1"
const PROVIDER_OTHER = "0195f2a0-6c1d-7a00-8000-0000000000a2"
const NOW = "2026-01-07T07:00:00.000Z"

type FullVisit = Extract<Visit, { view: "full" }>
type VitalsVisit = Extract<Visit, { view: "vitals" }>

function makeFullVisit(overrides: Partial<FullVisit> = {}): FullVisit {
  return {
    view: "full",
    id: VISIT_ID,
    providerId: PROVIDER_SELF,
    providerName: "د. تجريبي",
    appointmentId: null,
    version: 1,
    createdAt: NOW,
    updatedAt: NOW,
    vitals: { ...EMPTY_VITALS },
    complaint: null,
    history: null,
    exam: null,
    plan: null,
    nextVisitDate: null,
    diagnoses: [],
    ...overrides,
  }
}

function makeVitalsVisit(overrides: Partial<VitalsVisit> = {}): VitalsVisit {
  return {
    view: "vitals",
    id: VISIT_ID,
    providerId: PROVIDER_SELF,
    providerName: "د. تجريبي",
    appointmentId: null,
    version: 1,
    createdAt: NOW,
    updatedAt: NOW,
    vitals: { ...EMPTY_VITALS, bpSys: 120, bpDia: 80, pulse: 72 },
    ...overrides,
  }
}

function membership(
  role: StaffMembership["role"],
  clinicId = CLINIC,
): StaffMembership {
  return { clinicId, clinicName: "عيادة تجريبية", role }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  })
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe("visit autosave controller with fake timers", () => {
  it("waits 1999ms on v1 draft and sends once at 2000ms", async () => {
    const onPatch = vi.fn(async () =>
      makeFullVisit({ version: 2, complaint: "صداع" }),
    )
    const controller = createVisitAutosaveController({
      initialVisit: makeFullVisit({ version: 1 }),
      onPatch,
      onFetchLatest: async () => makeFullVisit({ version: 2 }),
    })

    controller.updateDraft((d) => ({ ...d, complaint: "صداع" }))
    expect(controller.getSnapshot().status).toBe("unsaved")

    await vi.advanceTimersByTimeAsync(AUTOSAVE_IDLE_MS - 1)
    expect(onPatch).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1)
    expect(onPatch).toHaveBeenCalledTimes(1)
    expect(onPatch).toHaveBeenCalledWith({
      expectedVersion: 1,
      complaint: "صداع",
    })
    expect(controller.getSnapshot().status).toBe("saved")
    expect(controller.getSnapshot().serverVisit.version).toBe(2)
    controller.dispose()
  })

  it("sends at once on leaving a changed field and sends nothing for an unchanged field", async () => {
    const onPatch = vi.fn(async () =>
      makeFullVisit({ version: 2, complaint: "ألم" }),
    )
    const controller = createVisitAutosaveController({
      initialVisit: makeFullVisit({ version: 1 }),
      onPatch,
      onFetchLatest: async () => makeFullVisit({ version: 2 }),
    })

    controller.blurField("history")
    expect(onPatch).not.toHaveBeenCalled()

    controller.updateDraft((d) => ({ ...d, complaint: "ألم" }))
    controller.blurField("complaint")
    await Promise.resolve()
    await Promise.resolve()

    expect(onPatch).toHaveBeenCalledTimes(1)
    expect(onPatch).toHaveBeenCalledWith({
      expectedVersion: 1,
      complaint: "ألم",
    })
    controller.dispose()
  })

  it("queues edits during an in-flight save and sends the next patch only after v2 arrives", async () => {
    const firstHold: { resolve?: (v: FullVisit) => void } = {}
    const onPatch = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<FullVisit>((resolve) => {
            firstHold.resolve = resolve
          }),
      )
      .mockImplementationOnce(async () =>
        makeFullVisit({ version: 3, complaint: "صداع شديد", history: "تاريخ" }),
      )

    const controller = createVisitAutosaveController({
      initialVisit: makeFullVisit({ version: 1 }),
      onPatch,
      onFetchLatest: async () => makeFullVisit({ version: 3 }),
    })

    controller.updateDraft((d) => ({ ...d, complaint: "صداع" }))
    void controller.saveNow()
    expect(onPatch).toHaveBeenCalledTimes(1)
    expect(controller.getSnapshot().status).toBe("saving")

    // Edit during in-flight save
    controller.updateDraft((d) => ({
      ...d,
      complaint: "صداع شديد",
      history: "تاريخ",
    }))
    controller.blurField("history")
    await vi.advanceTimersByTimeAsync(AUTOSAVE_IDLE_MS)
    // Still only 1 in-flight request!
    expect(onPatch).toHaveBeenCalledTimes(1)

    // Complete v1 -> v2
    firstHold.resolve?.(makeFullVisit({ version: 2, complaint: "صداع" }))
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()

    expect(onPatch).toHaveBeenCalledTimes(2)
    expect(onPatch).toHaveBeenNthCalledWith(2, {
      expectedVersion: 2,
      complaint: "صداع شديد",
      history: "تاريخ",
    })
    expect(controller.getSnapshot().draft.complaint).toBe("صداع شديد")
    expect(controller.getSnapshot().serverVisit.version).toBe(3)
    expect(controller.getSnapshot().status).toBe("saved")
    controller.dispose()
  })

  it("handles 409 conflict without auto-retry, fetches v3, and reapplies local dirty fields at v3 once", async () => {
    const v3 = makeFullVisit({
      version: 3,
      history: "تاريخ من الخادم",
      complaint: "شكوى قديمة",
    })
    const onPatch = vi
      .fn()
      .mockRejectedValueOnce(new ApiError(409, "CONFLICT", "errors.conflict"))
      .mockResolvedValueOnce(
        makeFullVisit({
          version: 4,
          history: "تاريخ من الخادم",
          complaint: "شكوى محلية",
        }),
      )
    const onFetchLatest = vi.fn(async () => v3)

    const controller = createVisitAutosaveController({
      initialVisit: makeFullVisit({ version: 1 }),
      onPatch,
      onFetchLatest,
    })

    controller.updateDraft((d) => ({ ...d, complaint: "شكوى محلية" }))
    await controller.saveNow()

    expect(controller.getSnapshot().inConflict).toBe(true)
    expect(controller.getSnapshot().status).toBe("conflict")
    expect(controller.getSnapshot().conflictServerVisit?.version).toBe(3)
    expect(controller.getSnapshot().draft.complaint).toBe("شكوى محلية")

    // Advancing timers must not auto-retry
    await vi.advanceTimersByTimeAsync(10_000)
    expect(onPatch).toHaveBeenCalledTimes(1)

    await controller.reapplyLocalEdits()
    expect(onPatch).toHaveBeenCalledTimes(2)
    expect(onPatch).toHaveBeenNthCalledWith(2, {
      expectedVersion: 3,
      complaint: "شكوى محلية",
    })
    expect(controller.getSnapshot().status).toBe("saved")
    expect(controller.getSnapshot().draft.history).toBe("تاريخ من الخادم")
    controller.dispose()
  })

  it("reloads server v3 and drops local edits when reload is chosen", async () => {
    const v3 = makeFullVisit({
      version: 3,
      complaint: "شكوى الخادم",
    })
    const onPatch = vi
      .fn()
      .mockRejectedValueOnce(new ApiError(409, "CONFLICT", "errors.conflict"))
    const controller = createVisitAutosaveController({
      initialVisit: makeFullVisit({ version: 1 }),
      onPatch,
      onFetchLatest: async () => v3,
    })

    controller.updateDraft((d) => ({ ...d, complaint: "شكوى محلية" }))
    await controller.saveNow()
    await controller.reloadFromServer()

    expect(controller.getSnapshot().inConflict).toBe(false)
    expect(controller.getSnapshot().status).toBe("saved")
    expect(controller.getSnapshot().draft.complaint).toBe("شكوى الخادم")
    expect(controller.getSnapshot().serverVisit.version).toBe(3)
    controller.dispose()
  })

  it("keeps typed complaint and shows unsaved (never saved) on 401 and network failure, and blocks navigation", async () => {
    const onPatch = vi
      .fn()
      .mockRejectedValueOnce(
        new ApiError(401, "UNAUTHENTICATED", "errors.unauthenticated"),
      )
      .mockRejectedValueOnce(
        new ApiError(0, "INTERNAL_ERROR", "errors.internal"),
      )

    const controller = createVisitAutosaveController({
      initialVisit: makeFullVisit({ version: 1 }),
      onPatch,
      onFetchLatest: async () => makeFullVisit({ version: 1 }),
    })

    controller.updateDraft((d) => ({ ...d, complaint: "شكوى مهمة" }))
    await controller.saveNow()

    expect(controller.getSnapshot().draft.complaint).toBe("شكوى مهمة")
    expect(controller.getSnapshot().status).toBe("unsaved")
    expect(controller.getSnapshot().status).not.toBe("saved")
    expect(arMessages.unsaved).toBe("لم يُحفظ بعد")
    expect(arMessages.saved).toBe("تم الحفظ")

    // Network failure on explicit retry
    await controller.saveNow()
    expect(controller.getSnapshot().draft.complaint).toBe("شكوى مهمة")
    expect(controller.getSnapshot().status).toBe("unsaved")

    // In-app navigation confirmation
    const confirmFn = vi.fn(() => false)
    expect(controller.confirmNavigation(confirmFn, "ar")).toBe(false)
    expect(confirmFn).toHaveBeenCalledWith(arMessages.leaveConfirm)
    controller.dispose()
  })

  it("makes zero PATCH when pulse is invalid (301)", async () => {
    const onPatch = vi.fn()
    const controller = createVisitAutosaveController({
      initialVisit: makeFullVisit({ version: 1 }),
      onPatch,
      onFetchLatest: async () => makeFullVisit({ version: 1 }),
    })

    controller.updateDraft((d) => ({
      ...d,
      vitals: { ...d.vitals, pulse: "301" },
    }))
    await vi.advanceTimersByTimeAsync(AUTOSAVE_IDLE_MS)

    expect(onPatch).not.toHaveBeenCalled()
    expect(controller.getSnapshot().validationError).toBe(true)
    expect(controller.getSnapshot().draft.vitals.pulse).toBe("301")
    expect(controller.getSnapshot().status).toBe("unsaved")
    controller.dispose()
  })

  it("sends exactly one PATCH for pulse 0072 and ends as saved without discarding typed text", async () => {
    const onPatch = vi.fn(async () =>
      makeFullVisit({
        version: 2,
        vitals: { ...EMPTY_VITALS, pulse: 72 },
      }),
    )
    const controller = createVisitAutosaveController({
      initialVisit: makeFullVisit({ version: 1 }),
      onPatch,
      onFetchLatest: async () => makeFullVisit({ version: 2 }),
    })

    controller.updateDraft((d) => ({
      ...d,
      vitals: { ...d.vitals, pulse: "0072" },
    }))
    await vi.advanceTimersByTimeAsync(AUTOSAVE_IDLE_MS)
    await vi.advanceTimersByTimeAsync(AUTOSAVE_IDLE_MS * 3)

    expect(onPatch).toHaveBeenCalledTimes(1)
    expect(onPatch).toHaveBeenCalledWith({
      expectedVersion: 1,
      vitals: { ...EMPTY_VITALS, pulse: 72 },
    })
    expect(controller.getSnapshot().status).toBe("saved")
    expect(controller.getSnapshot().draft.vitals.pulse).toBe("0072")
    controller.dispose()
  })

  it("normalizes Arabic digits, decimal vitals (37.0 vs 37), and trailing spaces without looping", async () => {
    const onPatch = vi.fn(async () =>
      makeFullVisit({
        version: 2,
        complaint: "صداع",
        vitals: { ...EMPTY_VITALS, pulse: 72, tempC: "37" },
      }),
    )
    const controller = createVisitAutosaveController({
      initialVisit: makeFullVisit({ version: 1 }),
      onPatch,
      onFetchLatest: async () => makeFullVisit({ version: 2 }),
    })

    controller.updateDraft((d) => ({
      ...d,
      complaint: "  صداع  ",
      vitals: { ...d.vitals, pulse: " ٠٧٢ ", tempC: "37.0" },
    }))
    await vi.advanceTimersByTimeAsync(AUTOSAVE_IDLE_MS)
    await vi.advanceTimersByTimeAsync(AUTOSAVE_IDLE_MS * 2)

    expect(onPatch).toHaveBeenCalledTimes(1)
    expect(controller.getSnapshot().status).toBe("saved")
    expect(controller.getSnapshot().draft.complaint).toBe("  صداع  ")
    expect(controller.getSnapshot().draft.vitals.tempC).toBe("37.0")
    controller.dispose()
  })

  it("asks confirmation for in-app navigation when dirty and does not ask when clean", async () => {
    const onPatch = vi.fn(async () =>
      makeFullVisit({ version: 2, complaint: "ألم" }),
    )
    const controller = createVisitAutosaveController({
      initialVisit: makeFullVisit({ version: 1 }),
      onPatch,
      onFetchLatest: async () => makeFullVisit({ version: 2 }),
    })

    const cleanConfirm = vi.fn(() => false)
    expect(shouldBlockInAppNavigation(controller, cleanConfirm, "ar")).toBe(
      false,
    )
    expect(cleanConfirm).not.toHaveBeenCalled()

    controller.updateDraft((d) => ({ ...d, complaint: "ألم" }))
    const cancelConfirm = vi.fn(() => false)
    expect(shouldBlockInAppNavigation(controller, cancelConfirm, "ar")).toBe(
      true,
    )
    expect(cancelConfirm).toHaveBeenCalledWith(arMessages.leaveConfirm)

    const allowConfirm = vi.fn(() => true)
    expect(shouldBlockInAppNavigation(controller, allowConfirm, "ar")).toBe(
      false,
    )
    expect(allowConfirm).toHaveBeenCalledWith(arMessages.leaveConfirm)
    controller.dispose()
  })
})

describe("visit SSR, roles, locale, and ICD search", () => {
  it("renders nurse SSR with vitals and without complaint", () => {
    const client = new QueryClient()
    client.setQueryData(
      visitDetailKey(CLINIC, PATIENT_ID, VISIT_ID),
      makeVitalsVisit(),
    )

    const markup = renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <VisitEditor
          locale="ar"
          clinicId={CLINIC}
          patientId={PATIENT_ID}
          visitId={VISIT_ID}
          membership={membership("nurse")}
        />
      </QueryClientProvider>,
    )

    expect(markup).toContain(arMessages.vitals)
    expect(markup).toContain('<span dir="ltr">120</span>')
    expect(markup).not.toContain(arMessages.complaint)
    expect(markup).not.toContain(arMessages.diagnoses)
  })

  it("skips fetch for unauthorized roles and renders forbidden", () => {
    const fetchSpy = vi.fn<typeof fetch>()
    vi.stubGlobal("fetch", fetchSpy)
    const client = new QueryClient()

    const markup = renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <VisitEditor
          locale="ar"
          clinicId={CLINIC}
          patientId={PATIENT_ID}
          visitId={VISIT_ID}
          membership={membership("secretary")}
        />
      </QueryClientProvider>,
    )

    expect(fetchSpy).not.toHaveBeenCalled()
    expect(markup).toContain(translate("ar", "errors.forbidden"))
    expect(visitViewForMembership(membership("accountant"), CLINIC)).toBeNull()
    expect(
      visitViewForMembership(membership("doctor", CLINIC_B), CLINIC),
    ).toBeNull()
  })

  it("renders English Visits heading when locale is en", () => {
    const client = new QueryClient()
    client.setQueryData(visitsListKey(CLINIC, PATIENT_ID, 1), {
      data: [makeFullVisit()],
      page: 1,
      pageSize: 20,
      total: 1,
    })

    const markup = renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <VisitsPage
          locale="en"
          clinicId={CLINIC}
          patientId={PATIENT_ID}
          membership={membership("doctor")}
        />
      </QueryClientProvider>,
    )

    expect(markup).toContain('lang="en" dir="ltr"')
    expect(markup).toContain(`>${enMessages.title}</h2>`)
    expect(markup).toContain(enMessages.new)
  })

  it("renders mock ICD z99.zz result with synthetic text and LTR code", async () => {
    const fetchSpy = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse({
        data: [
          {
            code: "Z99.ZZ01",
            labelEn: "Synthetic Alpha",
            labelAr: "تشخيص تجريبي أ",
          },
        ],
        page: 1,
        pageSize: 10,
        total: 1,
      }),
    )
    vi.stubGlobal("fetch", fetchSpy)

    const result = await searchIcdCodes(CLINIC, { q: "z99.zz" })
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    expect(result.data[0]?.code).toBe("Z99.ZZ01")

    const client = new QueryClient()
    client.setQueryData(
      visitDetailKey(CLINIC, PATIENT_ID, VISIT_ID),
      makeFullVisit({
        diagnoses: [
          {
            icd10Code: "Z99.ZZ01",
            text: "تشخيص تجريبي أ",
            isPrimary: true,
          },
        ],
      }),
    )
    const markup = renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <VisitEditor
          locale="ar"
          clinicId={CLINIC}
          patientId={PATIENT_ID}
          visitId={VISIT_ID}
          membership={membership("owner")}
        />
      </QueryClientProvider>,
    )

    expect(markup).toContain('<span dir="ltr"')
    expect(markup).toContain("Z99.ZZ01")
    expect(markup).toContain("تشخيص تجريبي أ")
  })

  it("resolves doctor self provider and owner provider selection", () => {
    const providers = [
      { id: PROVIDER_OTHER, name: "د. آخر", isSelf: false },
      { id: PROVIDER_SELF, name: "د. نفسي", isSelf: true },
    ]
    expect(
      resolveStartProviderId({
        role: "doctor",
        providers,
        appointmentProviderId: PROVIDER_OTHER,
      }),
    ).toBe(PROVIDER_SELF)
    expect(
      resolveStartProviderId({
        role: "owner",
        providers,
        appointmentProviderId: PROVIDER_OTHER,
      }),
    ).toBe(PROVIDER_OTHER)
    expect(canStartVisit(membership("doctor"), CLINIC)).toBe(true)
    expect(canStartVisit(membership("nurse"), CLINIC)).toBe(false)
    expect(
      canEditVisit(
        membership("doctor"),
        CLINIC,
        makeFullVisit({ providerId: PROVIDER_OTHER }),
        PROVIDER_SELF,
      ),
    ).toBe(false)
  })
})
