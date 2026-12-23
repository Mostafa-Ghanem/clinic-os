import { requestIdSchema } from "@clinic-os/shared/base"
import { describe, expect, it } from "vitest"
import { createApp } from "./app.ts"

describe("API app", () => {
  it("serves health with the standard response headers", async () => {
    const app = createApp({ logger: () => {} })
    const response = await app.request("/health")
    const requestId = response.headers.get("X-Request-Id")

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({ data: { status: "ok" } })
    expect(requestId).not.toBeNull()
    expect(requestIdSchema.safeParse(requestId).success).toBe(true)
    expect(response.headers.get("Cache-Control")).toBe("no-store")
  })

  it("returns a request-correlated not-found envelope", async () => {
    const app = createApp({ logger: () => {} })
    const response = await app.request("/missing")
    const requestId = response.headers.get("X-Request-Id")
    const body = await response.json()

    expect(response.status).toBe(404)
    expect(body).toMatchObject({
      error: {
        code: "NOT_FOUND",
        messageKey: "errors.notFound",
      },
    })
    expect(requestIdSchema.safeParse(requestId).success).toBe(true)
    expect(body).toMatchObject({ error: { requestId } })
    expect(response.headers.get("Cache-Control")).toBe("no-store")
  })
})
