import type { Database } from "@clinic-os/db/db"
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

  it("sends safe headers on every response, errors included", async () => {
    const auth = (trustedOrigin: string) =>
      createApp({
        logger: () => {},
        auth: {
          database: {
            transaction: async () => {
              throw new Error("synthetic failure")
            },
          } as unknown as Database,
          config: {
            trustedOrigin,
            secret: "synthetic-auth-secret-with-32-characters",
          },
        },
      })
    const secure = auth("https://clinic.example.test")
    for (const [path, status] of [
      ["/health", 200],
      ["/missing", 404],
      ["/v1/auth/session", 500],
    ] as const) {
      const { status: actual, headers } = await secure.request(path)
      expect(actual).toBe(status)
      expect(headers.get("X-Content-Type-Options")).toBe("nosniff")
      expect(headers.get("X-Frame-Options")).toBe("DENY")
      expect(headers.get("Referrer-Policy")).toBe("no-referrer")
      expect(headers.get("Cross-Origin-Resource-Policy")).toBe("same-origin")
      expect(headers.get("Content-Security-Policy")).toBe(
        "default-src 'none'; frame-ancestors 'none'",
      )
      expect(headers.get("Strict-Transport-Security")).toBe("max-age=31536000")
    }
    const local = await auth("http://127.0.0.1:5173").request("/health")
    expect(local.headers.get("Strict-Transport-Security")).toBeNull()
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
