import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"
import { createApp } from "../../app.ts"
import { registerAppointmentRoutes } from "../appointments/routes.ts"
import { registerPrevisitRoutes } from "../previsit/routes.ts"
import { A, config, createFixture, type Fixture, ORIGIN } from "./fixture.ts"

// Patient links are limited per caller address only. Nothing is counted against
// a clinic, a link or a phone, so naming a victim cannot lock the victim out.
let fixture: Fixture
let app: ReturnType<typeof createApp>

const RELAY = "10.0.0.1"
const answers = { details: {}, medical: { complaint: "شكوى تجريبية" } }

const call = (client: string, path: string, body: unknown) =>
  app.request(
    path,
    {
      method: "POST",
      headers: { "content-type": "application/json", "x-real-ip": client },
      body: JSON.stringify(body),
    },
    { incoming: { socket: { remoteAddress: RELAY } } },
  )

const quotaRows = async () =>
  (
    await fixture.db.admin.query<{ attempts: number }>(
      "SELECT attempts FROM sign_in_limits ORDER BY attempts",
    )
  ).rows.map((row) => Number(row.attempts))

beforeAll(async () => {
  fixture = await createFixture((target, db) => {
    const deps = { database: db.database, config }
    registerPrevisitRoutes(target, deps)
    registerAppointmentRoutes(target, deps)
  })
  // The composition the server uses, behind a trusted relay.
  app = createApp({
    logger: () => {},
    auth: {
      database: fixture.db.database,
      config: { ...config, trustedOrigin: ORIGIN },
      trustedRelays: new Set([RELAY]),
    },
  })
})

beforeEach(async () => {
  await fixture.db.admin.query("DELETE FROM sign_in_limits")
})

afterAll(async () => {
  await fixture?.db.close()
})

describe("public patient link quotas", () => {
  it("cannot be spent against a real link holder by a stranger", async () => {
    const issued = await fixture.request(
      "secretary",
      `/v1/clinics/${A.clinic}/appointments/${A.appointment}/previsit-form`,
      {},
    )
    const { token } = ((await issued.json()) as { data: { token: string } })
      .data
    const forged = `${A.clinic}.${"a".repeat(43)}`
    const unknownClinic = `018f7f0f-0000-7000-8000-00000000ffff.${"a".repeat(43)}`
    const offer = `${A.clinic}.${A.appointment}.${"a".repeat(43)}`
    const attempts: (readonly [string, unknown])[] = [
      ["/v1/public/previsit/view", { token: forged }],
      ["/v1/public/previsit/view", { token: unknownClinic }],
      ["/v1/public/previsit", { token: forged, answers }],
      ["/v1/public/waitlist/view", { token: offer }],
      ["/v1/public/waitlist/respond", { token: offer, action: "accept" }],
      ["/v1/public/previsit", { token: "not-a-token" }],
    ]

    let limited = false
    for (let i = 0; i < 40; i += 1) {
      const [path, body] = attempts[i % attempts.length] ?? attempts[0] ?? []
      const res = await call("203.0.113.9", path ?? "", body)
      expect([400, 429]).toContain(res.status)
      limited ||= res.status === 429
    }
    expect(limited).toBe(true)
    // One counter, the stranger's own, however many links and clinics named.
    expect(await quotaRows()).toEqual([30])

    const view = await call("198.51.100.7", "/v1/public/previsit/view", {
      token,
    })
    expect(view.status).toBe(200)
    const submitted = await call("198.51.100.7", "/v1/public/previsit", {
      token,
      answers,
    })
    expect(submitted.status).toBe(200)
    expect(await quotaRows()).toEqual([2, 30])
  })
})
