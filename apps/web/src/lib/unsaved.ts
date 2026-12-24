// What the open screen still holds, so that leaving from outside it, such as
// signing out, can ask or send first.
const unsaved = new Set<() => boolean>()
const pending = new Set<() => Promise<boolean>>()
let leaving = false

// True once the user has agreed to lose it, so the browser does not ask again.
export const isLeaving = () => leaving

export function registerUnsaved(check: () => boolean): () => void {
  unsaved.add(check)
  return () => {
    unsaved.delete(check)
  }
}

// A change that waits before it is sent. Resolves false when it is refused.
export function registerPendingSend(send: () => Promise<boolean>): () => void {
  pending.add(send)
  return () => {
    pending.delete(send)
  }
}

function mayDiscard(confirm: () => boolean): boolean {
  return ![...unsaved].some((check) => check()) || confirm()
}

// For a move to another page, which the browser would ask about once more.
export function confirmLeaving(confirm: () => boolean): boolean {
  if (![...unsaved].some((check) => check())) return true
  leaving = confirm()
  return leaving
}

export async function signOutIfSafe({
  confirm,
  sendFailed,
  signOut,
}: {
  readonly confirm: () => boolean
  readonly sendFailed: () => void
  readonly signOut: () => void
}): Promise<void> {
  if (!mayDiscard(confirm)) return
  const sent = await Promise.all([...pending].map((send) => send()))
  if (sent.includes(false)) sendFailed()
  else signOut()
}
