import { Hono } from "hono"
import { describe, expect, it } from "vitest"
import { z } from "zod"
import {
  DEFAULT_MAX_JSON_BYTES,
  type HttpEnv,
  jsonBody,
  notFound,
  onError,
  type RequestLogEntry,
  requestContext,
} from "./http.ts"

const requestId = "c8081953-2181-4436-8fc6-3c3c50ad50ab"
const inputSchema = z.strictObject({
  name: z.string(),
  items: z.array(z.string()),
})

function createApp(
  logger: (entry: RequestLogEntry) => void = () => {},
  clock: () => number = () => 10,
) {
  const app = new Hono<HttpEnv>()
  app.use(
    "*",
    requestContext(logger, () => requestId, clock),
  )
  app.onError(onError)
  app.notFound(notFound)
  app.post("/validate", async (context) => {
    const body = await jsonBody(context.req, inputSchema, "body")
    return context.json({ data: body })
  })
  app.get("/private", () => {
    throw new Error("private-token")
  })
  return app
}

describe("HTTP validation and errors", () => {
  it("adds a fresh request ID, no-store, and a restricted log entry", async () => {
    const logs: RequestLogEntry[] = []
    const times = [10, 14]
    const app = createApp(
      (entry) => logs.push(entry),
      () => times.shift() ?? 14,
    )

    const response = await app.request("/validate", {
      method: "POST",
      headers: {
        "content-type": "application/json; charset=utf-8",
        "x-request-id": "spoof",
      },
      body: JSON.stringify({ name: "synthetic", items: [] }),
    })

    expect(response.status).toBe(200)
    expect(response.headers.get("X-Request-Id")).toBe(requestId)
    expect(response.headers.get("Cache-Control")).toBe("no-store")
    expect(logs).toEqual([
      { requestId, method: "POST", status: 200, elapsedMs: 4 },
    ])
    expect(Object.keys(logs[0] ?? {})).toEqual([
      "requestId",
      "method",
      "status",
      "elapsedMs",
    ])
  })

  it("normalizes missing fields in Zod order", async () => {
    const app = createApp()
    const response = await app.request("/validate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ items: [] }),
    })

    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toMatchObject({
      error: {
        code: "VALIDATION_ERROR",
        messageKey: "errors.validation",
        requestId,
        details: [{ path: "body.name", code: "invalid_type" }],
      },
    })
  })

  it("maps malformed JSON to a safe validation error", async () => {
    const app = createApp()
    const response = await app.request("/validate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{private-token",
    })
    const text = await response.text()

    expect(response.status).toBe(400)
    expect(text).not.toContain("private-token")
    expect(text).toContain("errors.validation")
  })

  it("rejects oversized JSON bodies by content-length and by streamed bytes", async () => {
    const app = createApp()
    const oversized = JSON.stringify({
      name: "a".repeat(DEFAULT_MAX_JSON_BYTES + 1),
      items: [],
    })
    const declared = await app.request("/validate", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "content-length": String(Buffer.byteLength(oversized, "utf8")),
      },
      body: oversized,
    })
    expect(declared.status).toBe(400)

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(oversized))
        controller.close()
      },
    })
    const streamedInit: RequestInit & { duplex: "half" } = {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: stream,
      duplex: "half",
    }
    const streamed = await app.request("/validate", streamedInit)
    expect(streamed.status).toBe(400)
  })

  it("hides unknown error messages and logs the 500 response", async () => {
    const logs: RequestLogEntry[] = []
    const app = createApp((entry) => logs.push(entry))
    const response = await app.request("/private")
    const text = await response.text()

    expect(response.status).toBe(500)
    expect(text).not.toContain("private-token")
    expect(text).toContain("errors.internal")
    expect(logs[0]).toMatchObject({ requestId, method: "GET", status: 500 })
  })
})
