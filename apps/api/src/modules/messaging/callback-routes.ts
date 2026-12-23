import type { Database } from "@clinic-os/db/db"
import type { Id } from "@clinic-os/shared/base"
import type { Hono } from "hono"
import { v7 as uuidv7 } from "uuid"
import { AppError, type HttpEnv } from "../../lib/http.ts"
import {
  type DeliveryCallbackVerifier,
  MAX_CALLBACK_BYTES,
  processMessageCallback,
} from "./callbacks.ts"

export interface CallbackRoutesSetup {
  readonly database: Database
  readonly verifier: DeliveryCallbackVerifier
  readonly newId?: () => Id
  readonly clock?: () => Date
  readonly maxSkewMs?: number
}

async function readBoundedBody(request: Request): Promise<string | undefined> {
  const lengthHeader = request.headers.get("content-length")
  if (lengthHeader !== null) {
    const declared = Number(lengthHeader)
    if (Number.isFinite(declared) && declared > MAX_CALLBACK_BYTES) {
      return undefined
    }
  }
  const reader = request.body?.getReader()
  if (reader === undefined) return ""
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > MAX_CALLBACK_BYTES) {
        await reader.cancel()
        return undefined
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  return Buffer.concat(chunks, total).toString("utf8")
}

export function registerMessageCallbackRoutes(
  app: Hono<HttpEnv>,
  setup: CallbackRoutesSetup,
): void {
  const newId = setup.newId ?? (() => uuidv7())

  // Provider webhook route: authenticated via HMAC/verifier signature over raw bytes.
  // No Origin header is required here; all browser mutation routes still require Origin.
  app.post("/v1/callbacks/messages", async (context) => {
    context.header("Cache-Control", "no-store")
    const rawBody = await readBoundedBody(context.req.raw)
    if (rawBody === undefined) {
      throw new AppError("VALIDATION_ERROR")
    }
    const signature = context.req.header("x-callback-signature") ?? ""
    const result = await processMessageCallback(rawBody, signature, {
      verifier: setup.verifier,
      newId,
      ...(setup.clock === undefined ? {} : { clock: setup.clock }),
      ...(setup.maxSkewMs === undefined ? {} : { maxSkewMs: setup.maxSkewMs }),
      runInClinic: (clinicId, fn) =>
        setup.database.transaction(async (tx) => {
          await tx.setRole("clinic_app")
          await tx.setLocal("app.clinic_id", clinicId)
          return fn({ clinicId, orm: tx.orm })
        }),
    })
    if (!result.ok && result.reason === "unknown_message") {
      context.header("Retry-After", "30")
      return context.json({ ok: false }, 503)
    }
    if (!result.ok) {
      throw new AppError(
        result.reason === "invalid_body"
          ? "VALIDATION_ERROR"
          : "UNAUTHENTICATED",
      )
    }
    return context.json({ ok: true }, 200)
  })
}
