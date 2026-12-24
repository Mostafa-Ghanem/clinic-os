import {
  type Appointment,
  type AppointmentStatus,
  transitionDecision,
} from "@clinic-os/shared/appointments"
import { ApiError } from "../../../lib/client.ts"
import { patchAppointment } from "../api.ts"

export const UNDO_MS = 6000

export const BOARD_COLUMNS = ["booked", "arrived", "in_room", "done"] as const
export type BoardColumnKey = (typeof BOARD_COLUMNS)[number]

// Null for a cancelled or missed appointment, which is not on the board.
export function columnOf(status: AppointmentStatus): BoardColumnKey | null {
  if (status === "cancelled" || status === "no_show") return null
  return status === "confirmed" ? "booked" : status
}

// The step on a card's own button. Ending a visit for the doctor is never one
// press, so a card in the room has none here.
export function nextColumn(status: AppointmentStatus): BoardColumnKey | null {
  const column = columnOf(status)
  const target =
    column === "booked" ? "arrived" : column === "arrived" ? "in_room" : null
  return target !== null && transitionDecision(status, target) === "change"
    ? target
    : null
}

export type Move = {
  readonly id: string
  readonly name: string
  readonly to: AppointmentStatus
}

// A status change is terminal once the server has it, so "undo" means waiting
// before sending. keepalive lets the request outlive the page.
export async function sendStatus(
  clinicId: string,
  move: Pick<Move, "id" | "to">,
  keepalive: boolean,
): Promise<unknown> {
  const body = { action: "transition", status: move.to } as const
  if (!keepalive) return patchAppointment(clinicId, move.id, body)
  const response = await fetch(
    `/v1/clinics/${encodeURIComponent(clinicId)}/appointments/${encodeURIComponent(move.id)}`,
    {
      method: "PATCH",
      credentials: "same-origin",
      keepalive: true,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
  )
  if (response.ok) return undefined
  if (response.status === 409) {
    throw new ApiError(409, "CONFLICT", "errors.conflict")
  }
  if (response.status === 403) {
    throw new ApiError(403, "FORBIDDEN", "errors.forbidden")
  }
  throw new ApiError(response.status, "INTERNAL_ERROR", "errors.internal")
}

export type MoveQueueOptions = {
  readonly send: (move: Move, keepalive: boolean) => Promise<unknown>
  // The move still waiting, which can be undone.
  readonly onWaiting: (move: Move | null) => void
  readonly onSent: (move: Move) => void
  readonly onFailed: (move: Move, error: unknown) => void
  readonly delayMs?: number | undefined
}

export type MoveQueue = {
  add(move: Move): void
  undo(): Move | null
  // Sends the waiting move now; resolves when the server has answered.
  flush(keepalive?: boolean): Promise<void>
  // Sends the waiting move and waits for every other one still on its way.
  // False when the server refused one of them.
  drain(): Promise<boolean>
}

// At most one move waits. Another move, or leaving the page, sends it at once.
export function createMoveQueue(options: MoveQueueOptions): MoveQueue {
  let waiting: {
    readonly move: Move
    readonly timer: ReturnType<typeof setTimeout>
  } | null = null
  const sending = new Map<string, Promise<void>>()
  const unanswered = new Set<Promise<boolean>>()

  function take(): Move | null {
    if (waiting === null) return null
    const { move, timer } = waiting
    clearTimeout(timer)
    waiting = null
    options.onWaiting(null)
    return move
  }

  function flush(keepalive = false): Promise<void> {
    const move = take()
    if (move === null) return Promise.resolve()
    const before = sending.get(move.id)
    const post = () => options.send(move, keepalive)
    // Two steps of one card must reach the server in order, unless the page
    // is leaving and there is no time to wait.
    const request =
      before === undefined || keepalive ? post() : before.then(post)
    const answer = request.then(
      () => {
        options.onSent(move)
        return true
      },
      (error: unknown) => {
        options.onFailed(move, error)
        return false
      },
    )
    unanswered.add(answer)
    const done = answer.then(() => {
      unanswered.delete(answer)
    })
    sending.set(move.id, done)
    return done
  }

  return {
    add(move) {
      void flush()
      waiting = {
        move,
        timer: setTimeout(() => void flush(), options.delayMs ?? UNDO_MS),
      }
      options.onWaiting(move)
    },
    undo: take,
    flush,
    async drain() {
      void flush()
      return (await Promise.all(unanswered)).every(Boolean)
    },
  }
}

// Whole minutes since the arrival was recorded. The API keeps no arrival time,
// so the last change stands in for it.
export function waitingMinutes(
  appointment: Pick<Appointment, "updatedAt">,
  now: string,
): number {
  const elapsed = Date.parse(now) - Date.parse(appointment.updatedAt)
  return Math.max(0, Math.floor(elapsed / 60_000))
}
