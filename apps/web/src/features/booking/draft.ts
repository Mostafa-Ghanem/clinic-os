// The unfinished booking, kept in this tab so a refresh does not lose it.
// The one-time code and its handle are never stored.
const VERSION = 1

const blank = {
  date: "",
  branchId: "",
  serviceId: "",
  providerId: "",
  startsAt: "",
  fullName: "",
  phoneE164: "",
  reminderOptIn: false,
}
export type SavedBooking = typeof blank
export type DraftStore = Pick<Storage, "getItem" | "setItem" | "removeItem">

export const draftKey = (slug: string) => `clinic.booking.${slug}`

// There is no storage on a server, and a browser may refuse access to it.
function browserStore(): DraftStore | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage
  } catch {
    return null
  }
}

export function loadDraft(
  slug: string,
  store: DraftStore | null = browserStore(),
): SavedBooking | null {
  try {
    const value: unknown = JSON.parse(store?.getItem(draftKey(slug)) ?? "null")
    if (typeof value !== "object" || value === null) return null
    const saved = value as Readonly<Record<string, unknown>>
    if (saved.v !== VERSION) return null
    return Object.fromEntries(
      Object.entries(blank).map(([key, empty]) => [
        key,
        typeof saved[key] === typeof empty ? saved[key] : empty,
      ]),
    ) as SavedBooking
  } catch {
    return null
  }
}

export function saveDraft(
  slug: string,
  patch: Partial<SavedBooking>,
  store: DraftStore | null = browserStore(),
): void {
  try {
    store?.setItem(
      draftKey(slug),
      JSON.stringify({
        ...blank,
        ...loadDraft(slug, store),
        ...patch,
        v: VERSION,
      }),
    )
  } catch {
    // A full or blocked store only means a refresh starts again.
  }
}

export function clearDraft(
  slug: string,
  store: DraftStore | null = browserStore(),
): void {
  try {
    store?.removeItem(draftKey(slug))
  } catch {
    // Nothing could have been saved either.
  }
}
