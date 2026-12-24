import { describe, expect, it, vi } from "vitest"
import {
  createPrescriptionController,
  savePrescriptionNow,
} from "../prescriptions/editor.tsx"
import { saveThenEnd } from "./appointment.tsx"

function typed(onSave: () => Promise<never>) {
  const controller = createPrescriptionController({
    initialPrescription: null,
    onSave,
    onFetchLatest: async () => null,
  })
  controller.updateDraft((draft) => ({ ...draft, advice: "typed" }))
  return controller
}

describe("ending a visit with an unsaved prescription", () => {
  it("ends the visit only once the prescription is saved", async () => {
    const end = vi.fn()
    expect(await saveThenEnd(async () => true, end)).toBe(true)
    expect(end).toHaveBeenCalledOnce()
    end.mockClear()
    expect(await saveThenEnd(async () => false, end)).toBe(false)
    expect(end).not.toHaveBeenCalled()
  })

  it("reports a refused save", async () => {
    const controller = typed(() => Promise.reject(new Error("offline")))
    expect(await savePrescriptionNow(controller)).toBe(false)
  })
})
