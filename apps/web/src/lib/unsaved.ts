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

export const SEND_TIMEOUT_MS = 10_000

export async function signOutIfSafe({
  confirm,
  sendFailed,
  signOut,
  sending,
  timeoutMs = SEND_TIMEOUT_MS,
}: {
  readonly confirm: () => boolean
  // "silent": no answer came, so the change may or may not have arrived.
  readonly sendFailed: (why: "refused" | "silent") => void
  readonly signOut: () => void
  readonly sending?: ((on: boolean) => void) | undefined
  readonly timeoutMs?: number | undefined
}): Promise<void> {
  if (!mayDiscard(confirm)) return
  sending?.(true)
  let timer: ReturnType<typeof setTimeout> | undefined
  const sent = await Promise.race([
    Promise.all([...pending].map((send) => send())),
    new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), timeoutMs)
    }),
  ])
  clearTimeout(timer)
  sending?.(false)
  if (sent === null) sendFailed("silent")
  else if (sent.includes(false)) sendFailed("refused")
  else signOut()
}
