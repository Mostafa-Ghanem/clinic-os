import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { createApp } from "../apps/api/src/app.ts"
import { getStaffSession } from "../apps/web/src/clinic-session.tsx"
import {
  getPendingInvitations,
  issueStaffInvitation,
} from "../apps/web/src/features/administration/staff.tsx"
import {
  createTestDatabase,
  type TestDatabase,
} from "../packages/db/test/database.ts"

const ORIGIN = "http://127.0.0.1:5999"
const TOKEN = "synthetic-staff-bootstrap-token-32-chars"

// The web client's own requests, sent to the real API with an owner's cookie.
describe("staff page against the real API", () => {
  let db: TestDatabase

  beforeAll(async () => {
    db = await createTestDatabase()
    const app = createApp({
      logger: () => {},
      auth: {
        database: db.database,
        config: {
          trustedOrigin: ORIGIN,
          secret: "synthetic-staff-auth-secret-32-chars!!!!",
          bootstrapToken: TOKEN,
        },
      },
    })
    const owner = {
      email: "owner@example.test",
      password: "synthetic-staff-pass-1",
    }
    const post = (path: string, body: unknown) =>
      app.request(path, {
        method: "POST",
        headers: {
          Origin: ORIGIN,
          "Content-Type": "application/json",
          "x-clinic-bootstrap": TOKEN,
        },
        body: JSON.stringify(body),
      })
    await post("/v1/auth/register-owner", {
      ...owner,
      name: "Synthetic Owner",
      clinicName: "Synthetic Clinic",
      clinicSlug: "synthetic-staff",
    })
    const signedIn = await post("/v1/auth/sign-in", owner)
    const cookie = signedIn.headers
      .getSetCookie()
      .map((value) => value.split(";")[0])
      .join("; ")
    vi.stubGlobal("fetch", async (path: string, init: RequestInit = {}) => {
      const headers = new Headers(init.headers)
      headers.set("Cookie", cookie)
      headers.set("Origin", ORIGIN)
      return app.request(path, { ...init, headers })
    })
  })

  afterAll(async () => {
    vi.unstubAllGlobals()
    await db.close()
  })

  it("lists an invitation right after sending it", async () => {
    const clinicId = (await getStaffSession())?.clinicIds[0] ?? ""
    await issueStaffInvitation(clinicId, {
      email: "reception@example.test",
      role: "secretary",
      managed: true,
    })
    const pending = await getPendingInvitations(clinicId)
    expect(pending.data.map((row) => row.email)).toEqual([
      "reception@example.test",
    ])
  })
})
