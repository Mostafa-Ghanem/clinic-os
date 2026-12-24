import { translate } from "@clinic-os/i18n"
import type { PrescriptionDto } from "@clinic-os/shared/prescriptions"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { StaffMembership } from "../../clinic-session.tsx"
import { ApiError } from "../../lib/client.ts"
import { searchDrugs } from "./api.ts"
import arMessages from "./ar.json" with { type: "json" }
import {
  buildPrescriptionPut,
  canAccessPrescription,
  createPrescriptionController,
  hasUnsavedPrescription,
  invalidateVisitPrescription,
  PrescriptionEditor,
  prescriptionKey,
} from "./editor.tsx"
import enMessages from "./en.json" with { type: "json" }

const CLINIC = "0195f2a0-6c1d-7a00-8000-0000000000c1"
const CLINIC_B = "0195f2a0-6c1d-7a00-8000-0000000000c2"
const PATIENT_ID = "0195f2a0-6c1d-7a00-8000-0000000000e1"
const VISIT_ID = "0195f2a0-6c1d-7a00-8000-0000000000f1"
const PROVIDER_ID = "0195f2a0-6c1d-7a00-8000-0000000000a1"
const RX_ID = "0195f2a0-6c1d-7a00-8000-0000000000b1"
const DRUG_A = "0195f2a0-6c1d-7a00-8000-0000000000d1"
const DRUG_B = "0195f2a0-6c1d-7a00-8000-0000000000d2"
const ITEM_1 = "0195f2a0-6c1d-7a00-8000-000000000011"
const ITEM_2 = "0195f2a0-6c1d-7a00-8000-000000000012"
const STAMP_1 = "2026-01-07T07:00:00.000Z"
const STAMP_2 = "2026-01-07T07:05:00.000Z"

function membership(
  role: StaffMembership["role"],
  clinicId = CLINIC,
): StaffMembership {
  return { clinicId, clinicName: "عيادة تجريبية", role }
}

function makeRx(overrides: Partial<PrescriptionDto> = {}): PrescriptionDto {
  return {
    id: RX_ID,
    visitId: VISIT_ID,
    patientId: PATIENT_ID,
    providerId: PROVIDER_ID,
    branchId: null,
    visitAt: STAMP_1,
    advice: null,
    nextVisitDate: null,
    printedAt: null,
    updatedAt: STAMP_1,
    items: [
      {
        id: ITEM_1,
        position: 1,
        drugId: DRUG_A,
        freeText: null,
        dose: "1 tab",
        frequency: "BID",
        duration: "5 days",
        route: "oral",
        drugLabel: { nameAr: "دواء تجريبي أ", nameEn: "Synthetic Drug A" },
      },
      {
        id: ITEM_2,
        position: 2,
        drugId: DRUG_B,
        freeText: null,
        dose: "1 tab",
        frequency: "OD",
        duration: "7 days",
        route: null,
        drugLabel: { nameAr: "دواء تجريبي ب", nameEn: "Synthetic Drug B" },
      },
    ],
    checks: [],
    ...overrides,
  }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  })
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe("prescription editor SSR & guards", () => {
  it("renders two items ordered A/B plus synthetic banner in Arabic, and Prescription in English", () => {
    const client = new QueryClient()
    client.setQueryData(prescriptionKey(CLINIC, PATIENT_ID, VISIT_ID), makeRx())

    const arMarkup = renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <PrescriptionEditor
          locale="ar"
          clinicId={CLINIC}
          patientId={PATIENT_ID}
          visitId={VISIT_ID}
          membership={membership("doctor")}
        />
      </QueryClientProvider>,
    )

    expect(arMarkup).toContain(arMessages.synthetic)
    expect(arMarkup).toContain(arMessages.title)
    const idxA = arMarkup.indexOf("دواء تجريبي أ")
    const idxB = arMarkup.indexOf("دواء تجريبي ب")
    expect(idxA).toBeGreaterThan(-1)
    expect(idxB).toBeGreaterThan(idxA)

    const enMarkup = renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <PrescriptionEditor
          locale="en"
          clinicId={CLINIC}
          patientId={PATIENT_ID}
          visitId={VISIT_ID}
          membership={membership("owner")}
        />
      </QueryClientProvider>,
    )
    expect(enMarkup).toContain('lang="en" dir="ltr"')
    expect(enMarkup).toContain(`>${enMessages.title}</h2>`)
    expect(enMarkup).toContain(enMessages.synthetic)
  })

  it("makes zero requests for nurse and renders forbidden", () => {
    const fetchSpy = vi.fn<typeof fetch>()
    vi.stubGlobal("fetch", fetchSpy)
    const client = new QueryClient()

    const markup = renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <PrescriptionEditor
          locale="ar"
          clinicId={CLINIC}
          patientId={PATIENT_ID}
          visitId={VISIT_ID}
          membership={membership("nurse")}
        />
      </QueryClientProvider>,
    )

    expect(fetchSpy).not.toHaveBeenCalled()
    expect(markup).toContain(translate("ar", "errors.forbidden"))
    expect(canAccessPrescription(membership("nurse"), CLINIC)).toBe(false)
    expect(canAccessPrescription(membership("doctor", CLINIC_B), CLINIC)).toBe(
      false,
    )
  })

  it("renders warn labels including allergies_unrecorded", () => {
    const client = new QueryClient()
    client.setQueryData(
      prescriptionKey(CLINIC, PATIENT_ID, VISIT_ID),
      makeRx({
        checks: [
          { kind: "allergies_unrecorded", severity: "warn", positions: [1, 2] },
          { kind: "interaction", severity: "warn", positions: [1, 2] },
        ],
      }),
    )

    const markup = renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <PrescriptionEditor
          locale="ar"
          clinicId={CLINIC}
          patientId={PATIENT_ID}
          visitId={VISIT_ID}
          membership={membership("doctor")}
        />
      </QueryClientProvider>,
    )

    expect(markup).toContain(arMessages.allergiesUnrecorded)
    expect(markup).toContain("لم تُسجَّل حالة الحساسية")
    expect(markup).toContain(arMessages.interaction)
  })

  it("disables save when removing the last item", () => {
    const client = new QueryClient()
    client.setQueryData(
      prescriptionKey(CLINIC, PATIENT_ID, VISIT_ID),
      makeRx({ items: [] }),
    )

    const markup = renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <PrescriptionEditor
          locale="ar"
          clinicId={CLINIC}
          patientId={PATIENT_ID}
          visitId={VISIT_ID}
          membership={membership("doctor")}
        />
      </QueryClientProvider>,
    )

    expect(markup).toContain("disabled")
  })
})

describe("prescription controller state & conflicts", () => {
  it("counts an edited dose as unsaved until the server has it", async () => {
    const controller = createPrescriptionController({
      initialPrescription: makeRx(),
      onSave: async (body) =>
        makeRx({
          updatedAt: STAMP_2,
          items: makeRx().items.map((item, index) => ({
            ...item,
            dose: body.items[index]?.dose ?? "",
          })),
        }),
      onFetchLatest: async () => makeRx(),
    })
    const unsaved = () => hasUnsavedPrescription(controller.getSnapshot())
    expect(unsaved()).toBe(false)
    controller.updateDraft((draft) => ({
      ...draft,
      items: draft.items.map((item) => ({ ...item, dose: "2 tabs" })),
    }))
    expect(unsaved()).toBe(true)
    await controller.save()
    expect(unsaved()).toBe(false)
  })

  it("highlights first item on 400 block and does not clear draft", async () => {
    const onSave = vi
      .fn()
      .mockRejectedValueOnce(
        new ApiError(400, "VALIDATION_ERROR", "errors.validation", [
          { path: "body.items.0", code: "allergy" },
        ]),
      )

    const controller = createPrescriptionController({
      initialPrescription: makeRx(),
      onSave,
      onFetchLatest: async () => makeRx(),
    })

    await controller.save()

    const snap = controller.getSnapshot()
    expect(snap.blockedItems.get(0)).toBe("allergy")
    expect(snap.draft.items).toHaveLength(2)
    expect(snap.draft.items[0]?.drugId).toBe(DRUG_A)
    expect(snap.savedSuccess).toBe(false)
  })

  it("preserves both fields and selected IDs on 409, and supports reload or reapply", async () => {
    const latestFromServer = makeRx({
      updatedAt: STAMP_2,
      advice: "إرشاد الخادم",
    })
    const onSave = vi
      .fn()
      .mockRejectedValueOnce(new ApiError(409, "CONFLICT", "errors.conflict"))
      .mockResolvedValueOnce(
        makeRx({
          updatedAt: "2026-01-07T07:10:00.000Z",
          advice: "إرشاد محلي",
        }),
      )

    const controller = createPrescriptionController({
      initialPrescription: makeRx({ updatedAt: STAMP_1 }),
      onSave,
      onFetchLatest: async () => latestFromServer,
    })

    controller.updateDraft((d) => ({ ...d, advice: "إرشاد محلي" }))
    await controller.save()

    const conflictSnap = controller.getSnapshot()
    expect(conflictSnap.inConflict).toBe(true)
    expect(conflictSnap.draft.advice).toBe("إرشاد محلي")
    expect(conflictSnap.draft.items[0]?.drugId).toBe(DRUG_A)
    expect(conflictSnap.draft.items[1]?.drugId).toBe(DRUG_B)

    await controller.reapplyLocalEdits()
    expect(onSave).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        expectedUpdatedAt: STAMP_2,
        advice: "إرشاد محلي",
      }),
    )
    expect(controller.getSnapshot().inConflict).toBe(false)
    expect(controller.getSnapshot().savedSuccess).toBe(true)

    // Also test reloadFromServer
    await controller.reloadFromServer()
    expect(controller.getSnapshot().draft.advice).toBe("إرشاد الخادم")
  })

  it("uses mock saved stamp on the next request and invalidates only visit prescription key", async () => {
    const savedV1 = makeRx({ updatedAt: STAMP_1 })
    const savedV2 = makeRx({ updatedAt: STAMP_2 })
    const onSave = vi
      .fn()
      .mockResolvedValueOnce(savedV1)
      .mockResolvedValueOnce(savedV2)

    const controller = createPrescriptionController({
      initialPrescription: null,
      onSave,
      onFetchLatest: async () => savedV1,
    })

    controller.updateDraft((d) => ({
      ...d,
      items: [
        {
          key: "new-1",
          drugId: DRUG_A,
          drugLabel: { nameAr: "دواء تجريبي أ", nameEn: "Synthetic Drug A" },
          freeText: "",
          dose: "1 tab",
          frequency: "BID",
          duration: "5 days",
          route: "oral",
        },
      ],
    }))

    await controller.save()
    expect(onSave).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ expectedUpdatedAt: null }),
    )
    expect(controller.getSnapshot().savedStamp).toBe(STAMP_1)

    controller.updateDraft((d) => ({ ...d, advice: "بعد الأكل" }))
    await controller.save()
    expect(onSave).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ expectedUpdatedAt: STAMP_1 }),
    )
    expect(controller.getSnapshot().savedStamp).toBe(STAMP_2)

    const queryClient = new QueryClient()
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries")
    await invalidateVisitPrescription(queryClient, CLINIC, PATIENT_ID, VISIT_ID)
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: prescriptionKey(CLINIC, PATIENT_ID, VISIT_ID),
      exact: true,
    })
  })

  it("rejects empty items when removing the last item and searches synthetic drugs", async () => {
    const controller = createPrescriptionController({
      initialPrescription: makeRx({ items: makeRx().items.slice(0, 1) }),
      onSave: async () => makeRx(),
      onFetchLatest: async () => makeRx(),
    })

    controller.removeItem(0)
    expect(controller.getSnapshot().draft.items).toHaveLength(0)
    expect(buildPrescriptionPut(controller.getSnapshot().draft, null).ok).toBe(
      false,
    )

    const fetchSpy = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse({
        data: [
          {
            id: DRUG_A,
            nameAr: "دواء تجريبي أ",
            nameEn: "Synthetic Drug A",
            // The server sends these too.
            form: "synthetic tablet",
            strength: "synthetic",
            edaRegNo: "SYN-01",
          },
        ],
        page: 1,
        pageSize: 10,
        total: 1,
      }),
    )
    vi.stubGlobal("fetch", fetchSpy)
    const drugs = await searchDrugs(CLINIC, { q: "syn-01" })
    expect(drugs.data[0]?.id).toBe(DRUG_A)
  })
})
