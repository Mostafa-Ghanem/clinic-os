import { useSyncExternalStore } from "react"
import type { StaffMembership, StaffSession } from "./clinic-session.tsx"
import { clinicInPath } from "./navigation.ts"

const STORAGE_KEY = "clinic.selected"

type ChoiceStore = Pick<Storage, "getItem" | "setItem" | "removeItem">

// Kept for this browser tab only. Two tabs may work in two clinics.
function browserStore(): ChoiceStore | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage
  } catch {
    return null
  }
}

export function createClinicChoice(open: () => ChoiceStore | null) {
  let current: string | null | undefined
  const listeners = new Set<() => void>()
  function read(): string | null {
    if (current === undefined) {
      try {
        current = open()?.getItem(STORAGE_KEY) ?? null
      } catch {
        current = null
      }
    }
    return current
  }
  return {
    read,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    choose(clinicId: string | null) {
      if (read() === clinicId) return
      current = clinicId
      try {
        if (clinicId === null) open()?.removeItem(STORAGE_KEY)
        else open()?.setItem(STORAGE_KEY, clinicId)
      } catch {
        // The choice then lasts until the next page load.
      }
      for (const listener of listeners) listener()
    },
  }
}

const choice = createClinicChoice(browserStore)
export const chooseClinic = choice.choose

export function useChosenClinic(): string | null {
  return useSyncExternalStore(choice.subscribe, choice.read, () => null)
}

// The clinic in the address wins, then the only clinic, then the saved choice.
// Only a clinic from the session is ever returned.
export function selectedMembership(
  session: StaffSession,
  pathname: string,
  chosen: string | null,
): StaffMembership | null {
  const { memberships } = session
  const wanted = clinicInPath(pathname)
  return (
    memberships.find((item) => item.clinicId === wanted) ??
    (memberships.length === 1 ? memberships[0] : undefined) ??
    memberships.find((item) => item.clinicId === chosen) ??
    null
  )
}
