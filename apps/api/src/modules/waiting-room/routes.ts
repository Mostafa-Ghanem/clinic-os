import type { Database } from "@clinic-os/db/db"
import { dateSchema, idSchema } from "@clinic-os/shared/base"
import type { Hono } from "hono"
import { z } from "zod"
import { AppError, type HttpEnv, parseInput } from "../../lib/http.ts"
import type { AuthConfig } from "../auth/instance.ts"
import type { WaitingRoomEvent } from "./service.ts"
import {
  createStreamSlots,
  readWaitingSnapshot,
  sleepUntilAborted,
  streamWaitingRoom,
} from "./service.ts"

export interface WaitingRoomRouteDeps {
  readonly database: Database
  readonly config: AuthConfig
  readonly clock?: () => number
  readonly delay?: (ms: number, signal: AbortSignal) => Promise<void>
  readonly maxOpenStreams?: number
}

const DEFAULT_MAX_OPEN_STREAMS = 100

// Appointment planning covers 2000 to 2099, matching the scheduling contracts.
const planningDateSchema = dateSchema.refine(
  (date) => date >= "2000-01-01" && date <= "2099-12-31",
)

const streamQuerySchema = z.strictObject({
  branchId: idSchema,
  date: planningDateSchema,
})

function parseExactQuery(url: string): Record<string, string> {
  const query: Record<string, string> = {}
  for (const [key, value] of new URL(url).searchParams) {
    if (Object.hasOwn(query, key)) {
      throw new AppError("VALIDATION_ERROR", [
        { path: `query.${key}`, code: "duplicate" },
      ])
    }
    query[key] = value
  }
  return query
}

function formatEvent(event: WaitingRoomEvent): string {
  switch (event.kind) {
    case "retry":
      return `retry: ${event.ms}\n\n`
    case "snapshot":
      return `event: snapshot\ndata: ${JSON.stringify({ data: event.data })}\n\n`
    case "heartbeat":
      return ": heartbeat\n\n"
    case "revoked":
      return "event: revoked\ndata: {}\n\n"
  }
}

export function registerWaitingRoomRoutes(
  app: Hono<HttpEnv>,
  deps: WaitingRoomRouteDeps,
): void {
  const slots = createStreamSlots(
    deps.maxOpenStreams ?? DEFAULT_MAX_OPEN_STREAMS,
  )
  const timing = {
    clock: deps.clock ?? (() => Date.now()),
    delay: deps.delay ?? sleepUntilAborted,
  }
  const encoder = new TextEncoder()

  app.get("/v1/clinics/:clinicId/waiting-room/stream", async (context) => {
    const origin = context.req.header("origin")
    if (origin !== undefined && origin !== deps.config.trustedOrigin) {
      throw new AppError("FORBIDDEN")
    }
    const clinicId = parseInput(
      idSchema,
      context.req.param("clinicId"),
      "path.clinicId",
    )
    const query = parseInput(
      streamQuerySchema,
      parseExactQuery(context.req.url),
      "query",
    )
    const scope = {
      headers: context.req.raw.headers,
      clinicId,
      branchId: query.branchId,
      date: query.date,
    }
    // The first read authorizes before any stream starts, so errors stay JSON.
    const first = await readWaitingSnapshot(deps, scope)
    if (!slots.acquire()) {
      throw new AppError("RATE_LIMITED")
    }

    const controller = new AbortController()
    const onClientAbort = () => controller.abort()
    context.req.raw.signal.addEventListener("abort", onClientAbort, {
      once: true,
    })
    const events = streamWaitingRoom(
      timing,
      () => readWaitingSnapshot(deps, scope),
      first.data,
      controller.signal,
    )[Symbol.asyncIterator]()
    let released = false
    const release = () => {
      if (released) return
      released = true
      context.req.raw.signal.removeEventListener("abort", onClientAbort)
      slots.release()
    }

    const body = new ReadableStream<Uint8Array>(
      {
        async pull(out) {
          try {
            const next = await events.next()
            if (next.done) {
              release()
              out.close()
              return
            }
            out.enqueue(encoder.encode(formatEvent(next.value)))
          } catch {
            release()
            out.close()
          }
        },
        async cancel() {
          controller.abort()
          release()
          await events.return(undefined).catch(() => undefined)
        },
      },
      { highWaterMark: 0 },
    )

    return new Response(body, {
      status: 200,
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Accel-Buffering": "no",
        "X-Request-Id": context.get("requestId"),
      },
    })
  })
}
