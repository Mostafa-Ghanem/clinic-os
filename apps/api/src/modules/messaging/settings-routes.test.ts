import { createTestDatabase, type TestDatabase } from "@clinic-os/db/test"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { createApp } from "../../app.ts"
import type { AuthConfig } from "../auth/instance.ts"
import { signIn } from "../auth/instance.ts"
import { registerOwner } from "../auth/owner.ts"
import { registerBookingSettingsRoutes } from "./settings-routes.ts"

const ORIGIN = "https://clinic.example.test"
const CONFIG: AuthConfig = {
  trustedOrigin: ORIGIN,
  secret: "synthetic-auth-secret-with-32-characters",
}
const input = {
  published: true,
  publicBio: null,
  bookingMode: "instant",
  depositPiastres: 0,
  remindersEnabled: false,
  reminderChannel: "chat",
  smsFallback: false,
  templates: [
    {
      kind: "booking_confirmation",
      locale: "ar",
      body: "Ù…ÙˆØ¹Ø¯ {{clinicName}}",
      variables: ["clinicName"],
    },
  ],
}

describe("booking settings routes", () => {
  let db: TestDatabase
  let app: ReturnType<typeof createApp>
  let clinicId: string
  let cookie: string
  beforeAll(async () => {
    db = await createTestDatabase()
    app = createApp({ logger: () => {} })
    registerBookingSettingsRoutes(app, {
      database: db.database,
      config: CONFIG,
    })
    const owner = await registerOwner(db.database, CONFIG, {
      name: "Synthetic Owner",
      email: "settings-route@example.test",
      password: "Synthetic-test-123",
      clinicName: "Synthetic Clinic",
      clinicSlug: "settings-route",
    })
    clinicId = owner.clinicId
    const session = await db.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      return signIn(
        tx,
        CONFIG,
        {
          email: "settings-route@example.test",
          password: "Synthetic-test-123",
        },
        new Headers({ origin: ORIGIN }),
      )
    })
    cookie = session.cookies[0]?.split(";", 1)[0] ?? ""
  })
  afterAll(async () => {
    await db?.close()
  })
  it("requires a session and exact mutation origin, then round-trips owner settings", async () => {
    const path = `/v1/clinics/${clinicId}/booking-settings`
    expect((await app.request(path)).status).toBe(401)
    expect(
      (
        await app.request(path, {
          method: "PUT",
          headers: {
            origin: "https://wrong.test",
            cookie,
            "content-type": "application/json",
          },
          body: JSON.stringify(input),
        })
      ).status,
    ).toBe(403)
    const saved = await app.request(path, {
      method: "PUT",
      headers: { origin: ORIGIN, cookie, "content-type": "application/json" },
      body: JSON.stringify(input),
    })
    expect(saved.status).toBe(200)
    expect(saved.headers.get("cache-control")).toBe("no-store")
    expect((await saved.json()).data.slug).toBe("settings-route")
    expect((await app.request(path, { headers: { cookie } })).status).toBe(200)
    const invalid = await app.request(path, {
      method: "PUT",
      headers: { origin: ORIGIN, cookie, "content-type": "application/json" },
      body: JSON.stringify({ ...input, unexpected: true }),
    })
    expect(invalid.status).toBe(400)
  })
})
