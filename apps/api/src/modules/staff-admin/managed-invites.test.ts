import { createHash } from "node:crypto"
import type { Database } from "@clinic-os/db/db"
import { createTestDatabase, type TestDatabase } from "@clinic-os/db/test"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { createApp } from "../../app.ts"
import { withTenant } from "../../lib/tenancy.ts"
import { type AuthConfig, signIn } from "../auth/instance.ts"
import {
  acceptStaffInvite,
  issueStaffInvite,
  revokeStaffInvite,
} from "../auth/invite.ts"
import { registerOwner } from "../auth/owner.ts"
import { registerInvitationAdminRoutes } from "./managed-invites.ts"

const FIXED_NOW = new Date("2026-12-23T09:00:00.000Z")
const EXACT_EXPIRY = new Date("2026-12-24T09:00:00.000Z")
const FIXED_CLOCK = () => FIXED_NOW
const PASSWORD = "Synthetic-test-123"
const NAME = "مستخدم تجريبي"
const AUTH_CONFIG: AuthConfig = {
  trustedOrigin: "https://clinic.example.test",
  secret: "synthetic-auth-secret-with-32-characters",
}

const isPostgresMode =
  process.env.CLINIC_DB_MODE?.trim() === "postgres" ||
  Boolean(process.env.CLINIC_TEST_ADMIN_URL?.trim())

function synthEmail(local: string): string {
  return `${local}${String.fromCharCode(64)}example.test`
}

function withOrigin(source: Headers): Headers {
  const headers = new Headers(source)
  headers.set("origin", AUTH_CONFIG.trustedOrigin)
  return headers
}

function digestOf(token: string): Buffer {
  return createHash("sha256").update(token, "utf8").digest()
}

describe("managed staff invitations, custody and revocation", () => {
  let testDb: TestDatabase
  let app: ReturnType<typeof createApp>
  let clinicAId: string
  let ownerAId: string
  let clinicBId: string
  let ownerBId: string
  let ownerAHeaders: Headers
  const ownerAEmail = synthEmail("managed-owner-a")
  const ownerBEmail = synthEmail("managed-owner-b")

  function db(): Database {
    return testDb.database
  }

  async function signInHeaders(email: string): Promise<Headers> {
    const signedIn = await db().transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      return signIn(
        tx,
        AUTH_CONFIG,
        { email, password: PASSWORD },
        new Headers({ origin: AUTH_CONFIG.trustedOrigin }),
      )
    })
    const pair = signedIn.cookies[0]?.split(";", 1)[0]
    if (pair === undefined) throw new Error("Expected a session cookie")
    return new Headers({ cookie: pair })
  }

  async function send(
    method: string,
    path: string,
    headers: Headers,
    body?: unknown,
  ): Promise<Response> {
    const init: RequestInit = { method, headers }
    if (body !== undefined) {
      const sent = new Headers(headers)
      sent.set("content-type", "application/json")
      init.headers = sent
      init.body = JSON.stringify(body)
    }
    return app.request(path, init)
  }

  async function issueOrdinary(
    clinicId: string,
    ownerId: string,
    email: string,
    role: "secretary" | "nurse",
  ): Promise<string> {
    const issued = await withTenant(db(), clinicId, ownerId, (scope) =>
      issueStaffInvite(scope, { email, role }, FIXED_CLOCK),
    )
    return issued.token
  }

  async function issueManaged(
    email: string,
    role: "secretary" | "nurse" = "nurse",
    clock: () => Date = () => FIXED_NOW,
  ): Promise<string> {
    const issued = await withTenant(db(), clinicAId, ownerAId, (scope) =>
      issueStaffInvite(scope, { email, role }, clock, true),
    )
    return issued.token
  }

  function acceptAs(
    clinicId: string,
    token: string,
    headers: Headers = new Headers({ origin: AUTH_CONFIG.trustedOrigin }),
    clock: () => Date = () => FIXED_NOW,
  ) {
    return acceptStaffInvite(
      db(),
      AUTH_CONFIG,
      { clinicId, token, name: NAME, password: PASSWORD },
      headers,
      clock,
    )
  }

  async function userRow(email: string) {
    const rows = await testDb.admin.query<{
      id: string
      managed_clinic_id: string | null
    }>(
      "SELECT id::text AS id, managed_clinic_id FROM public.users WHERE email = $1",
      [email],
    )
    return rows.rows[0]
  }

  async function membershipCount(email: string, clinicId: string) {
    const rows = await testDb.admin.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM public.memberships m JOIN public.users u ON u.id = m.user_id WHERE u.email = $1 AND m.clinic_id = $2",
      [email, clinicId],
    )
    return rows.rows[0]?.n ?? 0
  }

  async function invitationRow(token: string) {
    const rows = await testDb.admin.query<{
      id: string
      managed: boolean
      used_at: string | null
      revoked_at: string | null
    }>(
      "SELECT id::text AS id, managed, used_at::text AS used_at, revoked_at::text AS revoked_at FROM public.staff_invitations WHERE token_digest = $1",
      [digestOf(token)],
    )
    return rows.rows[0]
  }

  async function deleteAuditCount(invitationId: string) {
    const rows = await testDb.admin.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM public.audit_log WHERE entity = 'staff_invitation' AND action = 'delete' AND entity_id = $1",
      [invitationId],
    )
    return rows.rows[0]?.n ?? 0
  }

  beforeAll(async () => {
    testDb = await createTestDatabase()

    const ownerA = await registerOwner(db(), AUTH_CONFIG, {
      name: "مالك تجريبي أ",
      email: ownerAEmail,
      password: PASSWORD,
      clinicName: "عيادة تجريبية أ",
      clinicSlug: "managed-demo-a",
    })
    clinicAId = ownerA.clinicId
    ownerAId = ownerA.userId

    const ownerB = await registerOwner(db(), AUTH_CONFIG, {
      name: "مالك تجريبي ب",
      email: ownerBEmail,
      password: PASSWORD,
      clinicName: "عيادة تجريبية ب",
      clinicSlug: "managed-demo-b",
    })
    clinicBId = ownerB.clinicId
    ownerBId = ownerB.userId

    ownerAHeaders = await signInHeaders(ownerAEmail)

    app = createApp({
      logger: () => {},
      mountFeatures: (instance) =>
        registerInvitationAdminRoutes(instance, {
          database: db(),
          config: AUTH_CONFIG,
          clock: FIXED_CLOCK,
        }),
    })
  })

  afterAll(async () => {
    await testDb?.close()
  })

  it("owner issues a managed invite over HTTP with 201 and stores the managed flag", async () => {
    const email = synthEmail("managed-nurse")
    const response = await send(
      "POST",
      `/v1/clinics/${clinicAId}/staff/managed-invites`,
      withOrigin(ownerAHeaders),
      { email, role: "nurse" },
    )
    expect(response.status).toBe(201)
    const body = (await response.json()) as {
      data: { clinicId: string; token: string; expiresAt: string }
    }
    expect(body.data.clinicId).toBe(clinicAId)
    expect(body.data.token).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect((await invitationRow(body.data.token))?.managed).toBe(true)
  })

  it("a new identity accepting a managed invite is bound to clinic A", async () => {
    const email = synthEmail("managed-bound")
    const token = await issueManaged(email)
    const accepted = await acceptAs(clinicAId, token)
    expect(accepted.role).toBe("nurse")
    const user = await userRow(email)
    expect(user?.managed_clinic_id).toBe(clinicAId)
    expect(await membershipCount(email, clinicAId)).toBe(1)
  })

  it("a managed invite for an email with an existing B identity fails generically and leaves B unchanged", async () => {
    const email = synthEmail("managed-b-existing")
    const bToken = await issueOrdinary(clinicBId, ownerBId, email, "secretary")
    await acceptAs(clinicBId, bToken)
    const before = await userRow(email)

    const token = await issueManaged(email)
    await expect(acceptAs(clinicAId, token)).rejects.toMatchObject({
      code: "INVITE_UNAVAILABLE",
    })
    const after = await userRow(email)
    expect(after).toEqual(before)
    expect(after?.managed_clinic_id).toBeNull()
    expect(await membershipCount(email, clinicAId)).toBe(0)
    expect(await membershipCount(email, clinicBId)).toBe(1)
  })

  it("an A-managed identity cannot accept an ordinary B invite", async () => {
    const email = synthEmail("managed-cross")
    const token = await issueManaged(email)
    await acceptAs(clinicAId, token)
    const headers = await signInHeaders(email)

    const bToken = await issueOrdinary(clinicBId, ownerBId, email, "nurse")
    await expect(
      acceptStaffInvite(
        db(),
        AUTH_CONFIG,
        { clinicId: clinicBId, token: bToken },
        headers,
        FIXED_CLOCK,
      ),
    ).rejects.toMatchObject({ code: "INVITE_UNAVAILABLE" })
    expect(await membershipCount(email, clinicBId)).toBe(0)
  })

  it("a managedClinicId injected into the request body is refused with 400", async () => {
    const email = synthEmail("managed-injected")
    const response = await send(
      "POST",
      `/v1/clinics/${clinicAId}/staff/managed-invites`,
      withOrigin(ownerAHeaders),
      { email, role: "nurse", managedClinicId: clinicBId },
    )
    expect(response.status).toBe(400)
    expect(await userRow(email)).toBeUndefined()
  })

  it("a failure before membership persists no identity and the token stays usable", async () => {
    const email = synthEmail("managed-retry")
    const token = await issueManaged(email)
    await expect(
      acceptStaffInvite(
        db(),
        AUTH_CONFIG,
        { clinicId: clinicAId, token, name: NAME },
        new Headers({ origin: AUTH_CONFIG.trustedOrigin }),
        FIXED_CLOCK,
      ),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" })
    expect(await userRow(email)).toBeUndefined()

    await acceptAs(clinicAId, token)
    expect(await membershipCount(email, clinicAId)).toBe(1)
  })

  it("replaying a used managed invite and accepting an expired one both fail with no second membership", async () => {
    const replayEmail = synthEmail("managed-replay")
    const replayToken = await issueManaged(replayEmail)
    await acceptAs(clinicAId, replayToken)
    await expect(acceptAs(clinicAId, replayToken)).rejects.toMatchObject({
      code: "INVITE_UNAVAILABLE",
    })
    expect(await membershipCount(replayEmail, clinicAId)).toBe(1)

    const expiredEmail = synthEmail("managed-expired")
    const expiredToken = await issueManaged(expiredEmail)
    await expect(
      acceptAs(
        clinicAId,
        expiredToken,
        new Headers({ origin: AUTH_CONFIG.trustedOrigin }),
        () => EXACT_EXPIRY,
      ),
    ).rejects.toMatchObject({ code: "INVITE_UNAVAILABLE" })
    expect(await userRow(expiredEmail)).toBeUndefined()
  })

  it("a revoked invite cannot be accepted and revoking twice writes one audit row", async () => {
    const email = synthEmail("managed-revoked")
    const token = await issueManaged(email)
    const invitation = await invitationRow(token)
    const invitationId = invitation?.id ?? ""

    const first = await send(
      "POST",
      `/v1/clinics/${clinicAId}/staff-invitations/${invitationId}/revoke`,
      withOrigin(ownerAHeaders),
    )
    expect(first.status).toBe(204)
    const second = await send(
      "POST",
      `/v1/clinics/${clinicAId}/staff-invitations/${invitationId}/revoke`,
      withOrigin(ownerAHeaders),
    )
    expect(second.status).toBe(204)
    expect(await deleteAuditCount(invitationId)).toBe(1)

    await expect(acceptAs(clinicAId, token)).rejects.toMatchObject({
      code: "INVITE_UNAVAILABLE",
    })
    expect(await userRow(email)).toBeUndefined()
  })

  it("revoking a used invitation returns 409", async () => {
    const email = synthEmail("managed-used-revoke")
    const token = await issueManaged(email)
    await acceptAs(clinicAId, token)
    const invitationId = (await invitationRow(token))?.id ?? ""
    const response = await send(
      "POST",
      `/v1/clinics/${clinicAId}/staff-invitations/${invitationId}/revoke`,
      withOrigin(ownerAHeaders),
    )
    expect(response.status).toBe(409)
  })

  it("the pending list is owner-scoped, omits used invites and carries no token or digest", async () => {
    const pendingEmail = synthEmail("managed-pending")
    const pendingToken = await issueManaged(pendingEmail)
    const pendingId = (await invitationRow(pendingToken))?.id ?? ""

    const response = await send(
      "GET",
      `/v1/clinics/${clinicAId}/staff-invitations`,
      new Headers(ownerAHeaders),
    )
    expect(response.status).toBe(200)
    const raw = await response.text()
    const body = JSON.parse(raw) as {
      data: Array<Record<string, unknown>>
    }
    const entry = body.data.find((row) => row.id === pendingId)
    expect(entry).toBeDefined()
    expect(Object.keys(entry ?? {}).sort()).toEqual([
      "email",
      "expiresAt",
      "id",
      "managed",
      "role",
    ])
    expect(raw).not.toContain(pendingToken)
    expect(raw).not.toContain("token")
    expect(raw).not.toContain("digest")
    expect(body.data.length).toBeLessThanOrEqual(100)
  })

  it("a secretary cannot list or revoke invitations, and a B invitation ID under A is not found", async () => {
    const secretaryEmail = synthEmail("managed-secretary")
    const secretaryToken = await issueOrdinary(
      clinicAId,
      ownerAId,
      secretaryEmail,
      "secretary",
    )
    await acceptAs(clinicAId, secretaryToken)
    const secretaryHeaders = await signInHeaders(secretaryEmail)

    const list = await send(
      "GET",
      `/v1/clinics/${clinicAId}/staff-invitations`,
      new Headers(secretaryHeaders),
    )
    expect(list.status).toBe(403)

    const pendingToken = await issueManaged(synthEmail("managed-guarded"))
    const pendingId = (await invitationRow(pendingToken))?.id ?? ""
    const revoke = await send(
      "POST",
      `/v1/clinics/${clinicAId}/staff-invitations/${pendingId}/revoke`,
      withOrigin(secretaryHeaders),
    )
    expect(revoke.status).toBe(403)

    const bEmail = synthEmail("managed-b-target")
    const bToken = await issueOrdinary(clinicBId, ownerBId, bEmail, "nurse")
    const bId = (await invitationRow(bToken))?.id ?? ""
    const crossClinic = await send(
      "POST",
      `/v1/clinics/${clinicAId}/staff-invitations/${bId}/revoke`,
      withOrigin(ownerAHeaders),
    )
    expect(crossClinic.status).toBe(404)
    expect((await invitationRow(bToken))?.revoked_at).toBeNull()
  })

  it.skipIf(!isPostgresMode)(
    "revoke and acceptance racing on one invitation leave either a revoked invite without membership or a used invite with one",
    async () => {
      const email = synthEmail("managed-race")
      const token = await issueManaged(email)
      const invitationId = (await invitationRow(token))?.id ?? ""

      await Promise.allSettled([
        withTenant(db(), clinicAId, ownerAId, (scope) =>
          revokeStaffInvite(scope, invitationId, FIXED_CLOCK),
        ),
        acceptAs(clinicAId, token),
      ])

      const row = await invitationRow(token)
      const members = await membershipCount(email, clinicAId)
      expect(row).toBeDefined()
      if (row?.revoked_at !== null) {
        expect(row?.used_at).toBeNull()
        expect(members).toBe(0)
      } else {
        expect(row?.used_at).not.toBeNull()
        expect(members).toBe(1)
      }
    },
  )
})
