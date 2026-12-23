import { randomBytes } from "node:crypto"
import { createTestDatabase, type TestDatabase } from "@clinic-os/db/test"
import { v7 as uuidv7 } from "uuid"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { createApp } from "../../app.ts"
import { type AuthConfig, signIn } from "./instance.ts"
import { registerOwner } from "./owner.ts"
import type { AuthSetup } from "./routes.ts"

const ORIGIN = "https://clinic.example.test"
const PASSWORD = "Synthetic-test-123"
const AUTH_CONFIG: AuthConfig = {
  trustedOrigin: ORIGIN,
  secret: "synthetic-auth-secret-with-32-characters",
}
const ISSUE_PATH = (clinicId: string) =>
  `/v1/clinics/${clinicId}/staff-invitations`
const ACCEPT_PATH = "/v1/auth/accept-invite"

function synthEmail(local: string): string {
  return `${local}${String.fromCharCode(64)}example.test`
}

function randomToken(): string {
  return randomBytes(32).toString("base64url")
}

type TestApp = ReturnType<typeof createApp>

type PostOptions = {
  readonly cookie?: string
  readonly origin?: string
  readonly env?: Record<string, unknown>
  readonly headers?: Record<string, string>
}

async function post(
  target: TestApp,
  path: string,
  body: unknown,
  options: PostOptions = {},
): Promise<Response> {
  return await target.request(
    path,
    {
      method: "POST",
      headers: new Headers({
        origin: options.origin ?? ORIGIN,
        "content-type": "application/json",
        ...(options.cookie === undefined ? {} : { cookie: options.cookie }),
        ...(options.headers ?? {}),
      }),
      body: typeof body === "string" ? body : JSON.stringify(body),
    },
    options.env,
  )
}

function peer(address: string): Record<string, unknown> {
  return { incoming: { socket: { remoteAddress: address } } }
}

async function cookieFor(testDb: TestDatabase, email: string): Promise<string> {
  const signedIn = await testDb.database.transaction(async (tx) => {
    await tx.setRole("clinic_auth")
    return signIn(
      tx,
      AUTH_CONFIG,
      { email, password: PASSWORD },
      new Headers({ origin: ORIGIN }),
    )
  })
  const pair = signedIn.cookies[0]?.split(";", 1)[0]
  if (pair === undefined || pair.length === 0) {
    throw new Error("Expected a session cookie")
  }
  return pair
}

describe("scoped staff invitation routes", () => {
  let testDb: TestDatabase
  let app: TestApp
  let clinicAId: string
  let clinicBId: string
  let ownerACookie: string
  let ownerBCookie: string
  let secretaryCookie: string
  let secretaryInviteToken: string
  let doctorInviteToken: string
  const secretaryEmail = synthEmail("route-secretary")
  const doctorEmail = synthEmail("route-doctor")
  const ownerAEmail = synthEmail("route-owner-a")
  const ownerBEmail = synthEmail("route-owner-b")

  beforeAll(async () => {
    testDb = await createTestDatabase()
    const setup: AuthSetup = {
      database: testDb.database,
      config: AUTH_CONFIG,
    }
    app = createApp({ logger: () => {}, auth: setup })

    const ownerA = await registerOwner(testDb.database, AUTH_CONFIG, {
      name: "Synthetic Owner A",
      email: ownerAEmail,
      password: PASSWORD,
      clinicName: "Synthetic Clinic A",
      clinicSlug: "routes-demo-a",
    })
    clinicAId = ownerA.clinicId
    const ownerB = await registerOwner(testDb.database, AUTH_CONFIG, {
      name: "Synthetic Owner B",
      email: ownerBEmail,
      password: PASSWORD,
      clinicName: "Synthetic Clinic B",
      clinicSlug: "routes-demo-b",
    })
    clinicBId = ownerB.clinicId
    ownerACookie = await cookieFor(testDb, ownerAEmail)
    ownerBCookie = await cookieFor(testDb, ownerBEmail)
  })

  afterAll(async () => {
    await testDb?.close()
  })

  it("guards issuance by session, tenant, role and origin before any write", async () => {
    const body = { email: secretaryEmail, role: "secretary" }
    expect((await post(app, ISSUE_PATH(clinicAId), body)).status).toBe(401)
    expect(
      (await post(app, ISSUE_PATH(clinicAId), body, { cookie: ownerBCookie }))
        .status,
    ).toBe(403)
    expect(
      (
        await post(app, ISSUE_PATH(clinicBId), body, {
          cookie: ownerACookie,
        })
      ).status,
    ).toBe(403)
    expect(
      (
        await post(
          app,
          ISSUE_PATH(clinicAId),
          { email: secretaryEmail, role: "owner" },
          { cookie: ownerACookie },
        )
      ).status,
    ).toBe(400)
    expect(
      (
        await post(app, ISSUE_PATH(clinicAId), body, {
          cookie: ownerACookie,
          origin: "https://other.example.test",
        })
      ).status,
    ).toBe(403)
    expect(
      (
        await post(
          app,
          ISSUE_PATH(clinicAId),
          { ...body, extra: true },
          { cookie: ownerACookie },
        )
      ).status,
    ).toBe(400)

    const issued = await post(app, ISSUE_PATH(clinicAId), body, {
      cookie: ownerACookie,
    })
    expect(issued.status).toBe(201)
    const data = (await issued.json()).data as {
      clinicId: string
      token: string
      expiresAt: string
    }
    expect(data.clinicId).toBe(clinicAId)
    expect(data.token).toHaveLength(43)
    expect(Date.parse(data.expiresAt)).toBeGreaterThan(Date.now())
    secretaryInviteToken = data.token

    const doctorIssued = await post(
      app,
      ISSUE_PATH(clinicAId),
      { email: doctorEmail, role: "doctor" },
      { cookie: ownerACookie },
    )
    doctorInviteToken = ((await doctorIssued.json()).data as { token: string })
      .token
  })

  it("rejects unknown tokens and accepts a valid secretary invite once", async () => {
    const random = await post(
      app,
      ACCEPT_PATH,
      {
        clinicId: clinicAId,
        token: randomToken(),
        name: "Synthetic Secretary",
        password: PASSWORD,
      },
      { env: peer("192.0.2.9") },
    )
    expect(random.status).toBe(410)

    const accepted = await post(
      app,
      ACCEPT_PATH,
      {
        clinicId: clinicAId,
        token: secretaryInviteToken,
        name: "Synthetic Secretary",
        password: PASSWORD,
      },
      { env: peer("192.0.2.9") },
    )
    expect(accepted.status).toBe(200)
    const accepted200 = (await accepted.json()).data as {
      clinicId: string
      userId: string
      role: string
    }
    expect(accepted200).toMatchObject({
      clinicId: clinicAId,
      role: "secretary",
    })

    const replay = await post(
      app,
      ACCEPT_PATH,
      {
        clinicId: clinicAId,
        token: secretaryInviteToken,
        name: "Synthetic Secretary",
        password: PASSWORD,
      },
      { env: peer("192.0.2.9") },
    )
    expect(replay.status).toBe(410)

    secretaryCookie = await cookieFor(testDb, secretaryEmail)
    expect(
      (
        await post(
          app,
          ISSUE_PATH(clinicAId),
          { email: doctorEmail, role: "nurse" },
          {
            cookie: secretaryCookie,
          },
        )
      ).status,
    ).toBe(403)
  })

  it("accepts a doctor invite with one provider and checks membership per clinic", async () => {
    const accepted = await post(
      app,
      ACCEPT_PATH,
      {
        clinicId: clinicAId,
        token: doctorInviteToken,
        name: "Synthetic Doctor",
        password: PASSWORD,
      },
      { env: peer("192.0.2.9") },
    )
    expect(accepted.status).toBe(200)
    const { userId, role } = (await accepted.json()).data as {
      userId: string
      role: string
    }
    expect(role).toBe("doctor")

    const memberships = await testDb.admin.query<{
      clinic_id: string
      role: string
    }>(
      "SELECT clinic_id, role FROM memberships WHERE user_id = $1 ORDER BY clinic_id",
      [userId],
    )
    expect(memberships.rows).toEqual([{ clinic_id: clinicAId, role: "doctor" }])
    const providers = await testDb.admin.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM providers WHERE user_id = $1 AND clinic_id = $2",
      [userId, clinicAId],
    )
    expect(providers.rows[0]?.count).toBe("1")
  })

  it("limits accepts per socket peer and clinic, ignoring forwarding headers", async () => {
    const fresh = () => ({
      clinicId: clinicAId,
      token: randomToken(),
      name: "Synthetic Visitor",
      password: PASSWORD,
    })
    const statuses: number[] = []
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const response = await post(app, ACCEPT_PATH, fresh(), {
        env: peer("192.0.2.1"),
      })
      statuses.push(response.status)
    }
    expect(statuses).toEqual([410, 410, 410, 410, 410])

    const sixth = await post(app, ACCEPT_PATH, fresh(), {
      env: peer("192.0.2.1"),
      headers: { "x-forwarded-for": "198.51.100.7" },
    })
    expect(sixth.status).toBe(429)

    const otherPeerInvite = await post(
      app,
      ISSUE_PATH(clinicAId),
      { email: synthEmail("route-limit-check"), role: "nurse" },
      { cookie: ownerACookie },
    )
    const otherToken = (
      (await otherPeerInvite.json()).data as { token: string }
    ).token
    const otherAccepted = await post(
      app,
      ACCEPT_PATH,
      {
        clinicId: clinicAId,
        token: otherToken,
        name: "Synthetic Nurse",
        password: PASSWORD,
      },
      { env: peer("192.0.2.2") },
    )
    expect(otherAccepted.status).toBe(200)

    const spoofed = await post(app, ACCEPT_PATH, fresh(), {
      env: peer("192.0.2.1"),
      headers: { "x-forwarded-for": "192.0.2.2" },
    })
    expect(spoofed.status).toBe(429)
  })

  it("does not let one peer's many clinic IDs block another peer", async () => {
    const issued = await post(
      app,
      ISSUE_PATH(clinicAId),
      { email: synthEmail("route-flood-victim"), role: "nurse" },
      { cookie: ownerACookie },
    )
    const victimToken = ((await issued.json()) as { data: { token: string } })
      .data.token

    // The quota is per client address and clinic, so many distinct clinic IDs
    // are never refused, and each one is a separate key that cannot block A.
    let flooderLast = 0
    for (let attempt = 0; attempt < 300; attempt += 1) {
      const response = await post(
        app,
        ACCEPT_PATH,
        {
          clinicId: uuidv7(),
          token: randomToken(),
          name: "Synthetic Flood",
          password: PASSWORD,
        },
        { env: peer("192.0.2.30") },
      )
      flooderLast = response.status
    }
    expect(flooderLast).not.toBe(429)

    const victim = await post(
      app,
      ACCEPT_PATH,
      {
        clinicId: clinicAId,
        token: victimToken,
        name: "Synthetic Nurse Two",
        password: PASSWORD,
      },
      { env: peer("192.0.2.31") },
    )
    expect(victim.status).toBe(200)
  })

  it("keeps the accept quota after the app is recreated over the same database", async () => {
    const restartPeer = "192.0.2.70"
    const accept = () =>
      post(
        app,
        ACCEPT_PATH,
        {
          clinicId: clinicAId,
          token: randomToken(),
          name: "Synthetic Restart",
          password: PASSWORD,
        },
        { env: peer(restartPeer) },
      )
    for (let attempt = 0; attempt < 5; attempt += 1) {
      expect((await accept()).status).toBe(410)
    }
    const recreated = createApp({
      logger: () => {},
      auth: { database: testDb.database, config: AUTH_CONFIG },
    })
    const response = await post(
      recreated,
      ACCEPT_PATH,
      {
        clinicId: clinicAId,
        token: randomToken(),
        name: "Synthetic Restart",
        password: PASSWORD,
      },
      { env: peer(restartPeer) },
    )
    expect(response.status).toBe(429)
  })

  it("keeps accept starts apart from sign-in attempts in both directions", async () => {
    const shared = "192.0.2.80"
    const email = synthEmail("route-separation")
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const failed = await post(
        app,
        "/v1/auth/sign-in",
        { email, password: "Synthetic-wrong-password-123" },
        { env: peer(shared) },
      )
      expect(failed.status).not.toBe(429)
    }
    const acceptAfterSignIn = await post(
      app,
      ACCEPT_PATH,
      {
        clinicId: clinicAId,
        token: randomToken(),
        name: "Synthetic Separate",
        password: PASSWORD,
      },
      { env: peer(shared) },
    )
    expect(acceptAfterSignIn.status).toBe(410)

    const other = "192.0.2.81"
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await post(
        app,
        ACCEPT_PATH,
        {
          clinicId: clinicAId,
          token: randomToken(),
          name: "Synthetic Separate",
          password: PASSWORD,
        },
        { env: peer(other) },
      )
    }
    const signInAfterAccepts = await post(
      app,
      "/v1/auth/sign-in",
      { email, password: "Synthetic-wrong-password-123" },
      { env: peer(other) },
    )
    expect(signInAfterAccepts.status).not.toBe(429)
  })

  it("stores only digests of the client address and clinic", async () => {
    const address = "192.0.2.90"
    await post(
      app,
      ACCEPT_PATH,
      {
        clinicId: clinicAId,
        token: randomToken(),
        name: "Synthetic Digest",
        password: PASSWORD,
      },
      { env: peer(address) },
    )
    const plain = await testDb.admin.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM sign_in_limits
       WHERE position(convert_to($1::text, 'UTF8') IN subject_digest) > 0
          OR position(convert_to($2::text, 'UTF8') IN subject_digest) > 0`,
      [address, clinicAId],
    )
    expect(plain.rows[0]?.count).toBe("0")
  })

  it("keeps clinic B free of memberships created for clinic A invites", async () => {
    const rows = await testDb.admin.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM memberships WHERE clinic_id = $1 AND role <> 'owner'",
      [clinicBId],
    )
    expect(rows.rows[0]?.count).toBe("0")
  })
})
