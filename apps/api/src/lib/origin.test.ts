import type { Database } from "@clinic-os/db/db"
import { describe, expect, it } from "vitest"
import { createApp } from "../app.ts"
import {
  isOriginExemptMutation,
  MUTATION_METHODS,
  ORIGIN_EXEMPT_MUTATION_PATTERNS,
} from "./origin.ts"

const TRUSTED_ORIGIN = "https://clinic.example.test"
const SYNTHETIC_ID = "01950000-0000-7000-8000-000000000001"

function materializePath(routePath: string): string {
  return routePath.replace(/:([A-Za-z0-9_]+)/g, (_match, name: string) =>
    name === "slug" ? "demo-clinic" : SYNTHETIC_ID,
  )
}

describe("centralOriginGuard", () => {
  it("protects every non-allowlisted mutation route registered by createApp", async () => {
    const unusedDb = {
      transaction: () => {
        throw new Error(
          "DB must not be touched when Origin is missing or wrong",
        )
      },
    } as unknown as Database

    const app = createApp({
      logger: () => {},
      auth: {
        database: unusedDb,
        config: {
          trustedOrigin: TRUSTED_ORIGIN,
          secret: "synthetic-origin-test-secret-32-chars",
        },
      },
      booking: {
        database: unusedDb,
        secret: "synthetic-booking-origin-secret-32ch",
        otpSecret: Buffer.from("synthetic-otp-origin-secret-32chars!", "utf8"),
      },
      messagingCallbacks: {
        database: unusedDb,
        verifier: { verify: () => undefined },
      },
    })

    const mutationRoutes = app.routes.filter((route) =>
      MUTATION_METHODS.has(route.method.toUpperCase()),
    )
    expect(mutationRoutes.length).toBeGreaterThan(20)

    const seen = new Set<string>()
    for (const route of mutationRoutes) {
      const key = `${route.method} ${route.path}`
      if (seen.has(key)) continue
      seen.add(key)

      const path = materializePath(route.path)
      const exempt = isOriginExemptMutation(route.method, path)
      if (exempt) {
        expect(
          ORIGIN_EXEMPT_MUTATION_PATTERNS.some((pattern) => pattern.test(path)),
        ).toBe(true)
        continue
      }

      const missing = await app.request(path, {
        method: route.method,
        headers: { "content-type": "application/json" },
        body: "{}",
      })
      expect(missing.status, `${key} without Origin`).toBe(403)

      const wrong = await app.request(path, {
        method: route.method,
        headers: {
          origin: "https://evil.example.test",
          "content-type": "application/json",
        },
        body: "{}",
      })
      expect(wrong.status, `${key} with wrong Origin`).toBe(403)
    }
  })

  it("allows only explicit non-cookie endpoints without Origin", () => {
    expect(isOriginExemptMutation("POST", "/v1/callbacks/messages")).toBe(true)
    expect(
      isOriginExemptMutation(
        "POST",
        "/v1/public/clinics/demo-clinic/challenges",
      ),
    ).toBe(true)
    expect(
      isOriginExemptMutation("POST", "/v1/public/clinics/demo-clinic/bookings"),
    ).toBe(true)
    expect(
      isOriginExemptMutation("POST", "/v1/public/clinics/demo-clinic/manage"),
    ).toBe(true)
    expect(isOriginExemptMutation("POST", "/v1/auth/sign-in")).toBe(false)
    expect(
      isOriginExemptMutation("POST", `/v1/clinics/${SYNTHETIC_ID}/patients`),
    ).toBe(false)
    expect(isOriginExemptMutation("GET", "/v1/auth/session")).toBe(true)
  })
})
