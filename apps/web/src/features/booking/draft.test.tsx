import {
  publicClinicSchema,
  publicSlotsQuerySchema,
} from "@clinic-os/shared/booking"
import {
  QueryClient,
  QueryClientProvider,
  QueryObserver,
} from "@tanstack/react-query"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, describe, expect, it, vi } from "vitest"
import { BookingConfirmation, submitOnlineBooking } from "./confirm.tsx"
import {
  clearDraft,
  type DraftStore,
  draftKey,
  loadDraft,
  saveDraft,
} from "./draft.ts"
import {
  checkDraft,
  freshSlots,
  isFresh,
  restoreSlotsOptions,
  restoreTime,
  startNewBooking,
} from "./page.tsx"
import { BookingPicker, getPublicClinic, pickerCatalogKey } from "./picker.tsx"

const SLUG = "clinic-demo"
const id = (tail: string) => `0195f2a0-6c1d-7a00-8000-0000000000${tail}`
const START = "2026-01-07T07:00:00.000Z"
const CLINIC = publicClinicSchema.parse({
  name: "Synthetic Clinic",
  slug: SLUG,
  logoUrl: null,
  publicBio: null,
  bookingMode: "instant",
  depositPiastres: 0,
  branches: ["b1", "b2"].map((tail) => ({ id: id(tail), name: tail })),
  providers: ["a1", "a2"].map((tail) => ({ id: id(tail), name: tail })),
  services: [
    {
      id: id("d1"),
      nameAr: "خدمة",
      nameEn: "Consultation",
      durationMin: 30,
      pricePiastres: 10000,
      providerIds: [id("a1"), id("a2")],
    },
  ],
})
const SAVED = {
  date: "2026-01-07",
  branchId: id("b1"),
  serviceId: id("d1"),
  providerId: id("a2"),
  startsAt: START,
  fullName: "Synthetic Patient",
  phoneE164: "01000000000",
  reminderOptIn: true,
}

function memory(): DraftStore & { readonly items: Map<string, string> } {
  const items = new Map<string, string>()
  return {
    items,
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => void items.set(key, value),
    removeItem: (key) => void items.delete(key),
  }
}
const refuse = () => {
  throw new Error("SecurityError")
}
afterEach(() => vi.unstubAllGlobals())

describe("saved booking draft", () => {
  it("saves in parts, restores per clinic, and clears", () => {
    const store = memory()
    saveDraft(SLUG, SAVED, store)
    saveDraft(SLUG, { fullName: "Another Synthetic" }, store)
    expect(loadDraft(SLUG, store)).toEqual({
      ...SAVED,
      fullName: "Another Synthetic",
    })
    expect(loadDraft("other-clinic", store)).toBeNull()
    clearDraft(SLUG, store)
    expect(store.items.size).toBe(0)
  })

  it("ignores another version, damaged text, and wrong types", () => {
    const store = memory()
    for (const raw of ["{", "null", '"x"', '{"v":2,"fullName":"x"}']) {
      store.setItem(draftKey(SLUG), raw)
      expect(loadDraft(SLUG, store)).toBeNull()
    }
    store.setItem(draftKey(SLUG), '{"v":1,"fullName":7,"code":"123456"}')
    expect(loadDraft(SLUG, store)).toMatchObject({ fullName: "" })
    expect(loadDraft(SLUG, store)).not.toHaveProperty("code")
  })

  it("does nothing, without failing, when storage is absent or refused", () => {
    const blocked = { getItem: refuse, setItem: refuse, removeItem: refuse }
    for (const store of [null, blocked]) {
      expect(() => saveDraft(SLUG, SAVED, store)).not.toThrow()
      expect(loadDraft(SLUG, store)).toBeNull()
      expect(() => clearDraft(SLUG, store)).not.toThrow()
    }
    // No window at all (server), then a window that refuses the property.
    expect(loadDraft(SLUG)).toBeNull()
    vi.stubGlobal("window", {
      get sessionStorage(): never {
        return refuse()
      },
    })
    expect(() => saveDraft(SLUG, SAVED)).not.toThrow()
    expect(loadDraft(SLUG)).toBeNull()
  })

  it("clears after a confirmed booking and keeps it after a failed one", async () => {
    const store = memory()
    vi.stubGlobal("window", { sessionStorage: store })
    saveDraft(SLUG, SAVED)
    const input = {
      ...SAVED,
      date: undefined,
      phoneE164: "+201000000000",
      challengeHandle: "H".repeat(43),
      code: "123456",
    }
    const { date: _, ...body } = input
    vi.stubGlobal("fetch", async () => new Response("{}", { status: 409 }))
    await expect(submitOnlineBooking(SLUG, body)).rejects.toThrow()
    expect(loadDraft(SLUG)).toEqual(SAVED)
    const data = {
      bookingCode: "ABCDEF123456",
      startsAt: START,
      endsAt: "2026-01-07T07:30:00.000Z",
      status: "confirmed",
      depositStatus: "none",
      manageToken: null,
    }
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ data })))
    await submitOnlineBooking(SLUG, body)
    expect(store.items.size).toBe(0)
  })

  it("puts the saved choices and patient details back on screen", () => {
    vi.stubGlobal("window", { sessionStorage: memory() })
    saveDraft(SLUG, SAVED)
    const client = new QueryClient()
    client.setQueryData(pickerCatalogKey(SLUG), CLINIC)
    const picker = renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <BookingPicker locale="en" slug={SLUG} />
      </QueryClientProvider>,
    )
    expect(picker).toContain("When suits you?")
    expect(picker).toContain('value="2026-01-07"')
    const summary = restoreTime(
      SAVED,
      CLINIC,
      [{ startsAt: START, endsAt: START }],
      "en",
    )
    if (!summary) throw new Error("expected the saved time to be restored")
    const form = renderToStaticMarkup(
      <BookingConfirmation locale="en" slug={SLUG} summary={summary} />,
    )
    expect(form).toContain('value="Synthetic Patient"')
    expect(form).toContain('value="01000000000"')
    expect(form).toContain("checked")
  })
})

describe("stale draft fallback", () => {
  const check = (patch: Partial<typeof SAVED>, today = "2026-01-07") =>
    checkDraft({ ...SAVED, ...patch }, CLINIC, today)

  it("keeps a draft that still matches the clinic", () => {
    expect(check({})).toEqual({ draft: SAVED, notice: undefined })
  })

  it("steps back to the first choice that is gone, and says so", () => {
    const branch = check({ branchId: id("b9") })
    expect(branch.draft).toMatchObject({ branchId: "", startsAt: "" })
    expect(branch.notice).toBe("restoreChanged")
    expect(check({ serviceId: id("d9") }).draft).toMatchObject({
      branchId: id("b1"),
      serviceId: "",
      providerId: "",
      startsAt: "",
    })
    const doctor = check({ providerId: id("a9") })
    expect(doctor.draft).toMatchObject({ serviceId: id("d1"), providerId: "" })
    expect(doctor.draft.fullName).toBe("Synthetic Patient")
  })

  it("moves a past day to today and drops its time", () => {
    const result = check({}, "2026-02-01")
    expect(result.draft).toMatchObject({ date: "2026-02-01", startsAt: "" })
    expect(result.notice).toBe("restoreChanged")
  })

  it.each(["2100-01-01", "2026-02-30", "soon"])(
    "replaces the unusable day %s with today and asks for the time again",
    (date) => {
      const result = check({ date })
      expect(result.draft).toMatchObject({ date: "2026-01-07", startsAt: "" })
      expect(result.draft.providerId).toBe(id("a2"))
      expect(result.notice).toBe("restoreChanged")
      expect(() =>
        publicSlotsQuerySchema.shape.date.parse(result.draft.date),
      ).not.toThrow()
    },
  )

  it("does not restore a time that has been taken", () => {
    expect(restoreTime(SAVED, CLINIC, [], "en")).toBeUndefined()
  })
})

describe("restore and new booking flows", () => {
  it("waits for a new answer instead of trusting cached free times", async () => {
    let answer = (_: Response) => {}
    vi.stubGlobal(
      "fetch",
      () => new Promise<Response>((resolve) => (answer = resolve)),
    )
    const client = new QueryClient()
    const options = restoreSlotsOptions(SLUG, { ...SAVED, slug: SLUG })
    client.setQueryData(options.queryKey, {
      available: [{ startsAt: START, endsAt: START }],
    })
    // Even a cache still counted as fresh is asked again.
    const observer = new QueryObserver(client, {
      ...options,
      staleTime: Number.POSITIVE_INFINITY,
    })
    const stop = observer.subscribe(() => {})
    expect(observer.getCurrentResult().data?.available).toHaveLength(1)
    expect(freshSlots(observer.getCurrentResult())).toBeUndefined()
    answer(new Response(JSON.stringify({ data: { available: [] } })))
    await vi.waitFor(() =>
      expect(freshSlots(observer.getCurrentResult())).toEqual([]),
    )
    stop()
  })

  it("does not accept cached times when the new request fails", async () => {
    vi.stubGlobal("fetch", async () => new Response("{}", { status: 500 }))
    const client = new QueryClient()
    const options = restoreSlotsOptions(SLUG, { ...SAVED, slug: SLUG })
    client.setQueryData(options.queryKey, {
      available: [{ startsAt: START, endsAt: START }],
    })
    const observer = new QueryObserver(client, options)
    const stop = observer.subscribe(() => {})
    await vi.waitFor(() =>
      expect(observer.getCurrentResult().isError).toBe(true),
    )
    expect(freshSlots(observer.getCurrentResult())).toBeUndefined()
    stop()
  })

  it("does not restore from a cached catalog whose refetch failed", async () => {
    let status = 500
    vi.stubGlobal(
      "fetch",
      async () => new Response(JSON.stringify({ data: CLINIC }), { status }),
    )
    const client = new QueryClient()
    client.setQueryData(pickerCatalogKey(SLUG), CLINIC)
    const observer = new QueryObserver(client, {
      queryKey: pickerCatalogKey(SLUG),
      queryFn: () => getPublicClinic(SLUG),
      retry: false,
      refetchOnMount: "always",
    })
    const stop = observer.subscribe(() => {})
    await vi.waitFor(() =>
      expect(observer.getCurrentResult().isError).toBe(true),
    )
    const failed = observer.getCurrentResult()
    expect(failed.data).toEqual(CLINIC)
    expect(failed.isFetchedAfterMount).toBe(true)
    expect(isFresh(failed)).toBe(false)
    status = 200
    await observer.refetch()
    expect(isFresh(observer.getCurrentResult())).toBe(true)
    stop()
  })

  it("starts a new booking with nothing carried over", () => {
    vi.stubGlobal("window", { sessionStorage: memory() })
    saveDraft(SLUG, SAVED)
    startNewBooking(SLUG)
    expect(loadDraft(SLUG)).toBeNull()
    const client = new QueryClient()
    client.setQueryData(pickerCatalogKey(SLUG), CLINIC)
    const markup = renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <BookingPicker locale="en" slug={SLUG} />
      </QueryClientProvider>,
    )
    expect(markup).toContain("Which branch?")
    expect(markup).not.toContain("Synthetic Patient")
  })
})
