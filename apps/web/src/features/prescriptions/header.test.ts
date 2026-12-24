import { QueryClient } from "@tanstack/react-query"
import { describe, expect, it } from "vitest"
import { invalidateAfterSave, prescriptionKey } from "./editor.tsx"

describe("saving a prescription", () => {
  it("also refreshes the last prescription in the patient header", async () => {
    const client = new QueryClient()
    const visit = prescriptionKey("c", "p", "v")
    const last = prescriptionKey("c", "p", "last")
    const other = prescriptionKey("c", "p", "other")
    for (const key of [visit, last, other]) client.setQueryData(key, null)
    await invalidateAfterSave(client, "c", "p", "v")
    expect(client.getQueryState(visit)?.isInvalidated).toBe(true)
    expect(client.getQueryState(last)?.isInvalidated).toBe(true)
    expect(client.getQueryState(other)?.isInvalidated).toBe(false)
  })
})
