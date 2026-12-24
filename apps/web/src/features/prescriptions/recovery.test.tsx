import type { PrescriptionDto } from "@clinic-os/shared/prescriptions"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import {
  createPrescriptionController,
  hasUnsavedPrescription,
  PrescriptionEditor,
  prescriptionKey,
  savePrescriptionNow,
} from "./editor.tsx"

const CLINIC = "0195f2a0-6c1d-7a00-8000-0000000000c1"
const PATIENT = "0195f2a0-6c1d-7a00-8000-0000000000e1"
const VISIT = "0195f2a0-6c1d-7a00-8000-0000000000f1"

describe("an unsaved prescription", () => {
  it("stays on screen when a background refresh fails", async () => {
    const client = new QueryClient()
    const queryKey = prescriptionKey(CLINIC, PATIENT, VISIT)
    client.setQueryData(queryKey, null)
    await client
      .fetchQuery({
        queryKey,
        queryFn: () => Promise.reject(new Error("offline")),
        retry: false,
      })
      .catch(() => undefined)
    expect(client.getQueryState(queryKey)?.status).toBe("error")

    const markup = renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <PrescriptionEditor
          locale="en"
          clinicId={CLINIC}
          patientId={PATIENT}
          visitId={VISIT}
          membership={{ clinicId: CLINIC, clinicName: "c", role: "doctor" }}
        />
      </QueryClientProvider>,
    )
    expect(markup).toContain("<textarea")
    expect(markup).toContain("Could not refresh")
  })

  it("keeps what was typed while the save was running", async () => {
    let finish: (saved: PrescriptionDto) => void = () => undefined
    const controller = createPrescriptionController({
      initialPrescription: null,
      onSave: () =>
        new Promise((resolve) => {
          finish = resolve
        }),
      onFetchLatest: async () => null,
    })
    controller.updateDraft((draft) => ({
      ...draft,
      advice: "first",
      items: [
        {
          key: "one",
          drugId: null,
          drugLabel: null,
          freeText: "medicine",
          dose: "1",
          frequency: "daily",
          duration: "5",
          route: "",
        },
      ],
    }))
    const saving = controller.save()
    controller.updateDraft((draft) => ({ ...draft, advice: "first and more" }))
    finish({
      advice: "first",
      nextVisitDate: null,
      items: [],
      checks: [],
      updatedAt: "2026-01-07T07:00:00.000Z",
    } as unknown as PrescriptionDto)
    await saving

    const snapshot = controller.getSnapshot()
    expect(snapshot.draft.advice).toBe("first and more")
    expect(hasUnsavedPrescription(snapshot)).toBe(true)
    expect(snapshot.savedSuccess).toBe(false)
  })

  it("waits for a save already running before ending the visit", async () => {
    let finish: (saved: PrescriptionDto) => void = () => undefined
    const saved = {
      advice: "first",
      nextVisitDate: null,
      items: [
        {
          drugId: null,
          drugLabel: null,
          freeText: "medicine",
          dose: "1",
          frequency: "daily",
          duration: "5",
          route: null,
        },
      ],
      checks: [],
      updatedAt: "2026-01-07T07:00:00.000Z",
    } as unknown as PrescriptionDto
    const controller = createPrescriptionController({
      initialPrescription: null,
      onSave: () =>
        new Promise((resolve) => {
          finish = resolve
        }),
      onFetchLatest: async () => null,
    })
    controller.updateDraft((draft) => ({
      ...draft,
      advice: "first",
      items: [
        {
          key: "one",
          drugId: null,
          drugLabel: null,
          freeText: "medicine",
          dose: "1",
          frequency: "daily",
          duration: "5",
          route: "",
        },
      ],
    }))
    const saving = controller.save()
    const ending = savePrescriptionNow(controller)
    finish(saved)
    await saving
    expect(await ending).toBe(true)
  })
})
