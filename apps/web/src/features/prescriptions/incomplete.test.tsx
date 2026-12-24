import { describe, expect, it, vi } from "vitest"
import {
  createPrescriptionController,
  emptyItemDraft,
  missingFields,
} from "./editor.tsx"

describe("an incomplete prescription", () => {
  it("names the empty required fields of each medicine", () => {
    expect(missingFields({ ...emptyItemDraft(), dose: "1" })).toEqual([
      "freeText",
      "frequency",
      "duration",
    ])
    expect(
      missingFields({
        ...emptyItemDraft(),
        drugId: "drug",
        dose: "1",
        frequency: "daily",
        duration: "5",
      }),
    ).toEqual([])
  })

  it("marks them once a save is refused, and sends nothing", async () => {
    const onSave = vi.fn()
    const controller = createPrescriptionController({
      initialPrescription: null,
      onSave,
      onFetchLatest: async () => null,
    })
    await controller.save()
    expect(controller.getSnapshot().showMissing).toBe(true)
    expect(onSave).not.toHaveBeenCalled()
    controller.updateDraft((draft) => ({ ...draft, advice: "typing" }))
    expect(controller.getSnapshot().showMissing).toBe(true)
  })
})
