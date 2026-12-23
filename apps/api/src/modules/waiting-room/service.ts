import type { Database } from "@clinic-os/db/db"
import type { Id } from "@clinic-os/shared/base"
import { cairoDayBounds } from "@clinic-os/shared/free-slots"
import {
  type WaitingRow,
  type WaitingSnapshot,
  waitingSnapshotSchema,
} from "@clinic-os/shared/patient-records"
import { hasPermission } from "@clinic-os/shared/permissions"
import { AppError } from "../../lib/http.ts"
import { withTenant } from "../../lib/tenancy.ts"
import { type AuthConfig, readSession } from "../auth/instance.ts"
import { branchExists, findWaitingRows } from "./repo.ts"

export const POLL_INTERVAL_MS = 2_000
export const HEARTBEAT_AFTER_MS = 15_000
export const ROTATE_AFTER_MS = 5 * 60_000
export const RETRY_MS = 3_000

export interface WaitingRoomDeps {
  readonly database: Database
  readonly config: AuthConfig
}

export interface WaitingRoomScope {
  readonly headers: Headers
  readonly clinicId: Id
  readonly branchId: Id
  readonly date: string
}

// Each poll authenticates from the cookie and holds its transaction only for one read.
export async function readWaitingSnapshot(
  deps: WaitingRoomDeps,
  input: WaitingRoomScope,
): Promise<WaitingSnapshot> {
  const session = await deps.database.transaction(async (tx) => {
    await tx.setRole("clinic_auth")
    return readSession(tx, deps.config, input.headers)
  })
  if (session === null) {
    throw new AppError("UNAUTHENTICATED")
  }
  return withTenant(
    deps.database,
    input.clinicId,
    session.userId,
    async (scope) => {
      if (!hasPermission(scope.role, "appointments:read")) {
        throw new AppError("FORBIDDEN")
      }
      if (!(await branchExists(scope, input.branchId))) {
        throw new AppError("NOT_FOUND")
      }
      const rows: WaitingRow[] = await findWaitingRows(
        scope,
        input.branchId,
        cairoDayBounds(input.date),
      )
      return waitingSnapshotSchema.parse({ data: rows })
    },
  )
}

export type WaitingRoomEvent =
  | { readonly kind: "retry"; readonly ms: number }
  | { readonly kind: "snapshot"; readonly data: WaitingRow[] }
  | { readonly kind: "heartbeat" }
  | { readonly kind: "revoked" }

export interface StreamTiming {
  readonly clock: () => number
  readonly delay: (ms: number, signal: AbortSignal) => Promise<void>
}

// Errors that mean the caller lost access, so the stream says so and closes.
function isAccessLoss(error: unknown): boolean {
  return (
    error instanceof AppError &&
    (error.code === "FORBIDDEN" ||
      error.code === "UNAUTHENTICATED" ||
      error.code === "NOT_FOUND")
  )
}

// Generator pulls one event at a time, so a slow client never queues snapshots.
export async function* streamWaitingRoom(
  timing: StreamTiming,
  read: () => Promise<WaitingSnapshot>,
  initial: WaitingRow[],
  signal: AbortSignal,
): AsyncGenerator<WaitingRoomEvent, void, undefined> {
  const started = timing.clock()
  let lastWrite = started
  let previous = JSON.stringify(initial)

  yield { kind: "retry", ms: RETRY_MS }
  yield { kind: "snapshot", data: initial }

  try {
    for (;;) {
      const elapsed = timing.clock() - started
      if (elapsed >= ROTATE_AFTER_MS) return
      const wait = Math.min(POLL_INTERVAL_MS, ROTATE_AFTER_MS - elapsed)
      await timing.delay(wait, signal)
      if (signal.aborted) return

      let snapshot: WaitingSnapshot
      try {
        snapshot = await read()
      } catch (error) {
        if (isAccessLoss(error)) {
          yield { kind: "revoked" }
        }
        return
      }
      if (signal.aborted) return

      const serialized = JSON.stringify(snapshot.data)
      if (serialized !== previous) {
        previous = serialized
        lastWrite = timing.clock()
        yield { kind: "snapshot", data: snapshot.data }
      } else if (timing.clock() - lastWrite >= HEARTBEAT_AFTER_MS) {
        lastWrite = timing.clock()
        yield { kind: "heartbeat" }
      }
    }
  } catch {
    // Aborts and unexpected failures close the stream without detail.
    return
  }
}

export function sleepUntilAborted(
  ms: number,
  signal: AbortSignal,
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error("aborted"))
      return
    }
    const onAbort = () => {
      clearTimeout(timer)
      reject(new Error("aborted"))
    }
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort)
      resolve()
    }, ms)
    signal.addEventListener("abort", onAbort, { once: true })
  })
}

// Process-local cap on open streams; each process limits itself.
export function createStreamSlots(max: number) {
  let open = 0
  return {
    acquire(): boolean {
      if (open >= max) return false
      open += 1
      return true
    },
    release(): void {
      open = Math.max(0, open - 1)
    },
    size(): number {
      return open
    },
  }
}
