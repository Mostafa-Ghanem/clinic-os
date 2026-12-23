import { createHash, randomBytes } from "node:crypto"
import type { Database } from "@clinic-os/db/db"
import { createTestDatabase, type TestDatabase } from "@clinic-os/db/test"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import type { AppError } from "../../lib/http.ts"
import { withTenant } from "../../lib/tenancy.ts"
import { type AuthConfig, signIn } from "./instance.ts"
import {
  acceptStaffInvite,
  INVITATION_ROLES,
  issueStaffInvite,
} from "./invite.ts"
import { registerOwner } from "./owner.ts"

const FIXED_NOW = new Date("2026-12-23T09:00:00.000Z")
const EXACT_EXPIRY = new Date("2026-12-24T09:00:00.000Z")
const FIXED_CLOCK = () => FIXED_NOW
const PASSWORD = "Synthetic-test-123"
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

function cookieHeaders(cookies: readonly string[]): Headers {
  const pair = cookies[0]?.split(";", 1)[0]
  if (pair === undefined || pair.length === 0) {
    throw new Error("Expected a session cookie")
  }
  return new Headers({ cookie: pair })
}

function createDeferred() {
  let resolve = () => {}
  const promise = new Promise<void>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

async function signInHeaders(
  database: Database,
  email: string,
): Promise<Headers> {
  const signedIn = await database.transaction(async (tx) => {
    await tx.setRole("clinic_auth")
    return signIn(
      tx,
      AUTH_CONFIG,
      { email, password: PASSWORD },
      new Headers({ origin: AUTH_CONFIG.trustedOrigin }),
    )
  })
  return cookieHeaders(signedIn.cookies)
}

describe("atomic staff invitation issue and acceptance", () => {
  let testDb: TestDatabase
  let clinicAId: string
  let ownerAId: string
  let clinicBId: string
  let ownerBId: string
  const ownerAEmail = synthEmail("invite-owner-a")
  const ownerBEmail = synthEmail("invite-owner-b")

  beforeAll(async () => {
    testDb = await createTestDatabase()

    const ownerA = await registerOwner(testDb.database, AUTH_CONFIG, {
      name: "مالك تجريبي أ",
      email: ownerAEmail,
      password: PASSWORD,
      clinicName: "عيادة تجريبية أ",
      clinicSlug: "invite-demo-a",
    })
    clinicAId = ownerA.clinicId
    ownerAId = ownerA.userId

    const ownerB = await registerOwner(testDb.database, AUTH_CONFIG, {
      name: "مالك تجريبي ب",
      email: ownerBEmail,
      password: PASSWORD,
      clinicName: "عيادة تجريبية ب",
      clinicSlug: "invite-demo-b",
    })
    clinicBId = ownerB.clinicId
    ownerBId = ownerB.userId
  })

  afterAll(async () => {
    await testDb?.close()
  })

  it("issues a 43-char token expiring in 24h, stores only its SHA-256 digest, and writes a secret-free audit row", async () => {
    const targetEmail = synthEmail("digest-check")
    const issued = await withTenant(
      testDb.database,
      clinicAId,
      ownerAId,
      (scope) =>
        issueStaffInvite(
          scope,
          { email: `  ${targetEmail.toUpperCase()}  `, role: "secretary" },
          FIXED_CLOCK,
        ),
    )

    expect(Object.keys(issued).sort()).toEqual([
      "clinicId",
      "expiresAt",
      "token",
    ])
    expect(issued.clinicId).toBe(clinicAId)
    expect(issued.expiresAt).toBe("2026-12-24T09:00:00.000Z")
    expect(issued.token).toHaveLength(43)
    expect(issued.token).toMatch(/^[A-Za-z0-9_-]{43}$/)

    const expectedDigest = createHash("sha256")
      .update(issued.token, "utf8")
      .digest()
    const rows = await testDb.admin.query<{
      id: string
      email: string
      role: string
      token_digest: Buffer | Uint8Array | string
      expires_at: string
    }>(
      "SELECT id::text AS id, email, role, token_digest, expires_at FROM public.staff_invitations WHERE clinic_id = $1 AND email = $2",
      [clinicAId, targetEmail],
    )
    expect(rows.rows).toHaveLength(1)
    const stored = rows.rows[0]
    expect(stored?.email).toBe(targetEmail)
    expect(stored?.role).toBe("secretary")
    const rawDigest = stored?.token_digest
    const digestBuffer = Buffer.isBuffer(rawDigest)
      ? rawDigest
      : rawDigest instanceof Uint8Array
        ? Buffer.from(rawDigest)
        : typeof rawDigest === "string"
          ? Buffer.from(
              rawDigest.startsWith("\\x") ? rawDigest.slice(2) : rawDigest,
              "hex",
            )
          : Buffer.alloc(0)
    expect(digestBuffer.equals(expectedDigest)).toBe(true)
    expect(digestBuffer.toString("utf8")).not.toContain(issued.token)

    const audit = await testDb.admin.query<{
      entity: string
      action: string
      actor_id: string
      diff_json: Record<string, unknown>
    }>(
      "SELECT entity, action, actor_id::text AS actor_id, diff_json FROM public.audit_log WHERE clinic_id = $1 AND entity_id = $2",
      [clinicAId, stored?.id],
    )
    expect(audit.rows).toEqual([
      {
        entity: "staff_invitation",
        action: "create",
        actor_id: ownerAId,
        diff_json: { role: "secretary" },
      },
    ])
  })

  it("rejects issuance of role owner with 400 and issuance by a secretary with 403", async () => {
    await expect(
      withTenant(testDb.database, clinicAId, ownerAId, (scope) =>
        issueStaffInvite(
          scope,
          { email: synthEmail("bad-owner"), role: "owner" },
          FIXED_CLOCK,
        ),
      ),
    ).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      status: 400,
    } satisfies Partial<AppError>)

    const secEmail = synthEmail("sec-cannot-issue")
    const issued = await withTenant(
      testDb.database,
      clinicAId,
      ownerAId,
      (scope) =>
        issueStaffInvite(
          scope,
          { email: secEmail, role: "secretary" },
          FIXED_CLOCK,
        ),
    )
    const accepted = await acceptStaffInvite(
      testDb.database,
      AUTH_CONFIG,
      {
        clinicId: clinicAId,
        token: issued.token,
        name: "سكرتيرة تجريبية",
        password: PASSWORD,
      },
      new Headers(),
      FIXED_CLOCK,
    )

    await expect(
      withTenant(testDb.database, clinicAId, accepted.userId, (scope) =>
        issueStaffInvite(
          scope,
          { email: synthEmail("denied-target"), role: "nurse" },
          FIXED_CLOCK,
        ),
      ),
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      status: 403,
    } satisfies Partial<AppError>)
  })

  it("accepts one invite for each of the five roles and creates a provider row only for doctor", async () => {
    for (const role of INVITATION_ROLES) {
      const email = synthEmail(`role-${role}`)
      const suppliedName = `عضو تجريبي ${role}`
      const issued = await withTenant(
        testDb.database,
        clinicAId,
        ownerAId,
        (scope) => issueStaffInvite(scope, { email, role }, FIXED_CLOCK),
      )

      const accepted = await acceptStaffInvite(
        testDb.database,
        AUTH_CONFIG,
        {
          clinicId: clinicAId,
          token: issued.token,
          name: `  ${suppliedName}  `,
          password: PASSWORD,
        },
        new Headers(),
        FIXED_CLOCK,
      )

      expect(accepted.clinicId).toBe(clinicAId)
      expect(accepted.role).toBe(role)

      const membershipRows = await testDb.admin.query<{
        id: string
        role: string
        active: boolean
      }>(
        "SELECT id::text AS id, role, active FROM public.memberships WHERE clinic_id = $1 AND user_id = $2",
        [clinicAId, accepted.userId],
      )
      expect(membershipRows.rows).toHaveLength(1)
      expect(membershipRows.rows[0]?.role).toBe(role)
      expect(membershipRows.rows[0]?.active).toBe(true)

      const providerRows = await testDb.admin.query<{ display_name: string }>(
        "SELECT display_name FROM public.providers WHERE clinic_id = $1 AND user_id = $2",
        [clinicAId, accepted.userId],
      )
      if (role === "doctor") {
        expect(providerRows.rows).toEqual([{ display_name: suppliedName }])
      } else {
        expect(providerRows.rows).toEqual([])
      }

      const auditRows = await testDb.admin.query<{
        entity: string
        action: string
        actor_id: string
        diff_json: Record<string, unknown>
      }>(
        "SELECT entity, action, actor_id::text AS actor_id, diff_json FROM public.audit_log WHERE clinic_id = $1 AND entity = 'membership' AND entity_id = $2",
        [clinicAId, membershipRows.rows[0]?.id],
      )
      expect(auditRows.rows).toEqual([
        {
          entity: "membership",
          action: "create",
          actor_id: accepted.userId,
          diff_json: { role },
        },
      ])
    }
  })

  it("returns 410 for wrong clinic, unknown secret, replay, and exact expiry, and 400 for non-canonical tokens", async () => {
    const email = synthEmail("unavailable-cases")
    const issued = await withTenant(
      testDb.database,
      clinicAId,
      ownerAId,
      (scope) =>
        issueStaffInvite(scope, { email, role: "secretary" }, FIXED_CLOCK),
    )

    // Non-canonical 43-char base64url (trailing bits non-zero: ends in 'B' instead of 'A')
    const nonCanonicalToken = `${"A".repeat(42)}B`
    await expect(
      acceptStaffInvite(
        testDb.database,
        AUTH_CONFIG,
        {
          clinicId: clinicAId,
          token: nonCanonicalToken,
          name: "مستخدم تجريبي",
          password: PASSWORD,
        },
        new Headers(),
        FIXED_CLOCK,
      ),
    ).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      status: 400,
    } satisfies Partial<AppError>)

    // Wrong clinic -> 410
    await expect(
      acceptStaffInvite(
        testDb.database,
        AUTH_CONFIG,
        {
          clinicId: clinicBId,
          token: issued.token,
          name: "مستخدم تجريبي",
          password: PASSWORD,
        },
        new Headers(),
        FIXED_CLOCK,
      ),
    ).rejects.toMatchObject({
      code: "INVITE_UNAVAILABLE",
      status: 410,
    } satisfies Partial<AppError>)

    // Unknown valid canonical secret -> 410
    await expect(
      acceptStaffInvite(
        testDb.database,
        AUTH_CONFIG,
        {
          clinicId: clinicAId,
          token: randomBytes(32).toString("base64url"),
          name: "مستخدم تجريبي",
          password: PASSWORD,
        },
        new Headers(),
        FIXED_CLOCK,
      ),
    ).rejects.toMatchObject({
      code: "INVITE_UNAVAILABLE",
      status: 410,
    } satisfies Partial<AppError>)

    // Exact expiry (now === expiresAt) -> 410
    await expect(
      acceptStaffInvite(
        testDb.database,
        AUTH_CONFIG,
        {
          clinicId: clinicAId,
          token: issued.token,
          name: "مستخدم تجريبي",
          password: PASSWORD,
        },
        new Headers(),
        () => EXACT_EXPIRY,
      ),
    ).rejects.toMatchObject({
      code: "INVITE_UNAVAILABLE",
      status: 410,
    } satisfies Partial<AppError>)

    // Valid accept then replay -> 410
    await acceptStaffInvite(
      testDb.database,
      AUTH_CONFIG,
      {
        clinicId: clinicAId,
        token: issued.token,
        name: "مستخدم تجريبي",
        password: PASSWORD,
      },
      new Headers(),
      FIXED_CLOCK,
    )

    await expect(
      acceptStaffInvite(
        testDb.database,
        AUTH_CONFIG,
        {
          clinicId: clinicAId,
          token: issued.token,
          name: "مستخدم تجريبي",
          password: PASSWORD,
        },
        new Headers(),
        FIXED_CLOCK,
      ),
    ).rejects.toMatchObject({
      code: "INVITE_UNAVAILABLE",
      status: 410,
    } satisfies Partial<AppError>)

    // Revoked invite -> 410
    const revokedInvite = await withTenant(
      testDb.database,
      clinicAId,
      ownerAId,
      (scope) =>
        issueStaffInvite(
          scope,
          { email: synthEmail("revoked-case"), role: "nurse" },
          FIXED_CLOCK,
        ),
    )
    await testDb.admin.query(
      "UPDATE public.staff_invitations SET revoked_at = $1 WHERE clinic_id = $2 AND token_digest = $3",
      [
        FIXED_NOW.toISOString(),
        clinicAId,
        createHash("sha256").update(revokedInvite.token).digest(),
      ],
    )
    await expect(
      acceptStaffInvite(
        testDb.database,
        AUTH_CONFIG,
        {
          clinicId: clinicAId,
          token: revokedInvite.token,
          name: "ممرض ملغى",
          password: PASSWORD,
        },
        new Headers(),
        FIXED_CLOCK,
      ),
    ).rejects.toMatchObject({
      code: "INVITE_UNAVAILABLE",
      status: 410,
    } satisfies Partial<AppError>)
  })

  it("handles same-role idempotent accept, conflicting role 409, and inactive membership 409", async () => {
    const secEmail = synthEmail("repeat-secretary")
    const firstInvite = await withTenant(
      testDb.database,
      clinicAId,
      ownerAId,
      (scope) =>
        issueStaffInvite(
          scope,
          { email: secEmail, role: "secretary" },
          FIXED_CLOCK,
        ),
    )
    const firstAccepted = await acceptStaffInvite(
      testDb.database,
      AUTH_CONFIG,
      {
        clinicId: clinicAId,
        token: firstInvite.token,
        name: "سكرتيرة مكررة",
        password: PASSWORD,
      },
      new Headers(),
      FIXED_CLOCK,
    )
    const secHeaders = await signInHeaders(testDb.database, secEmail)

    const auditCountBefore = await testDb.admin.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM public.audit_log WHERE clinic_id = $1 AND entity = 'membership' AND actor_id = $2",
      [clinicAId, firstAccepted.userId],
    )
    expect(auditCountBefore.rows[0]?.count).toBe("1")

    // Second secretary invite as same active secretary: keeps 1 membership, adds 0 membership audit rows, consumes invite
    const secondInvite = await withTenant(
      testDb.database,
      clinicAId,
      ownerAId,
      (scope) =>
        issueStaffInvite(
          scope,
          { email: secEmail, role: "secretary" },
          FIXED_CLOCK,
        ),
    )
    const secondAccepted = await acceptStaffInvite(
      testDb.database,
      AUTH_CONFIG,
      { clinicId: clinicAId, token: secondInvite.token },
      secHeaders,
      FIXED_CLOCK,
    )
    expect(secondAccepted).toEqual({
      clinicId: clinicAId,
      userId: firstAccepted.userId,
      role: "secretary",
    })

    const membershipsAfterSame = await testDb.admin.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM public.memberships WHERE clinic_id = $1 AND user_id = $2",
      [clinicAId, firstAccepted.userId],
    )
    const auditCountAfterSame = await testDb.admin.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM public.audit_log WHERE clinic_id = $1 AND entity = 'membership' AND actor_id = $2",
      [clinicAId, firstAccepted.userId],
    )
    expect(membershipsAfterSame.rows[0]?.count).toBe("1")
    expect(auditCountAfterSame.rows[0]?.count).toBe("1")

    // Doctor invite accepted by active secretary -> 409, role stays secretary, invite stays unused
    const doctorInvite = await withTenant(
      testDb.database,
      clinicAId,
      ownerAId,
      (scope) =>
        issueStaffInvite(
          scope,
          { email: secEmail, role: "doctor" },
          FIXED_CLOCK,
        ),
    )
    await expect(
      acceptStaffInvite(
        testDb.database,
        AUTH_CONFIG,
        { clinicId: clinicAId, token: doctorInvite.token },
        secHeaders,
        FIXED_CLOCK,
      ),
    ).rejects.toMatchObject({
      code: "CONFLICT",
      status: 409,
    } satisfies Partial<AppError>)

    const roleAfterConflict = await testDb.admin.query<{ role: string }>(
      "SELECT role FROM public.memberships WHERE clinic_id = $1 AND user_id = $2",
      [clinicAId, firstAccepted.userId],
    )
    const doctorInviteRow = await testDb.admin.query<{
      used_at: string | null
    }>(
      "SELECT used_at FROM public.staff_invitations WHERE clinic_id = $1 AND token_digest = $2",
      [clinicAId, createHash("sha256").update(doctorInvite.token).digest()],
    )
    expect(roleAfterConflict.rows[0]?.role).toBe("secretary")
    expect(doctorInviteRow.rows[0]?.used_at).toBeNull()

    // Inactive membership -> 409, stays inactive, invite stays unused
    await testDb.admin.query(
      "UPDATE public.memberships SET active = false WHERE clinic_id = $1 AND user_id = $2",
      [clinicAId, firstAccepted.userId],
    )
    const inactiveInvite = await withTenant(
      testDb.database,
      clinicAId,
      ownerAId,
      (scope) =>
        issueStaffInvite(
          scope,
          { email: secEmail, role: "secretary" },
          FIXED_CLOCK,
        ),
    )
    await expect(
      acceptStaffInvite(
        testDb.database,
        AUTH_CONFIG,
        { clinicId: clinicAId, token: inactiveInvite.token },
        secHeaders,
        FIXED_CLOCK,
      ),
    ).rejects.toMatchObject({
      code: "CONFLICT",
      status: 409,
    } satisfies Partial<AppError>)

    const inactiveRow = await testDb.admin.query<{ active: boolean }>(
      "SELECT active FROM public.memberships WHERE clinic_id = $1 AND user_id = $2",
      [clinicAId, firstAccepted.userId],
    )
    const inactiveInviteRow = await testDb.admin.query<{
      used_at: string | null
    }>(
      "SELECT used_at FROM public.staff_invitations WHERE clinic_id = $1 AND token_digest = $2",
      [clinicAId, createHash("sha256").update(inactiveInvite.token).digest()],
    )
    expect(inactiveRow.rows[0]?.active).toBe(false)
    expect(inactiveInviteRow.rows[0]?.used_at).toBeNull()
  })

  it("rejects logged-in B identity with wrong email (403) and lets existing B identity join A with its own valid session", async () => {
    const ownerBHeaders = await signInHeaders(testDb.database, ownerBEmail)

    // Logged-in B identity attempting to accept invite for another email -> 403
    const otherInvite = await withTenant(
      testDb.database,
      clinicAId,
      ownerAId,
      (scope) =>
        issueStaffInvite(
          scope,
          { email: synthEmail("other-person"), role: "nurse" },
          FIXED_CLOCK,
        ),
    )
    await expect(
      acceptStaffInvite(
        testDb.database,
        AUTH_CONFIG,
        { clinicId: clinicAId, token: otherInvite.token },
        ownerBHeaders,
        FIXED_CLOCK,
      ),
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      status: 403,
    } satisfies Partial<AppError>)

    // Invite targeting existing ownerBEmail without session -> 403
    const crossClinicInvite = await withTenant(
      testDb.database,
      clinicAId,
      ownerAId,
      (scope) =>
        issueStaffInvite(
          scope,
          { email: ownerBEmail, role: "doctor" },
          FIXED_CLOCK,
        ),
    )
    await expect(
      acceptStaffInvite(
        testDb.database,
        AUTH_CONFIG,
        { clinicId: clinicAId, token: crossClinicInvite.token },
        new Headers(),
        FIXED_CLOCK,
      ),
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      status: 403,
    } satisfies Partial<AppError>)

    // Existing ownerBEmail with valid ownerB session joins A as doctor without altering B
    const joinedA = await acceptStaffInvite(
      testDb.database,
      AUTH_CONFIG,
      { clinicId: clinicAId, token: crossClinicInvite.token },
      ownerBHeaders,
      FIXED_CLOCK,
    )
    expect(joinedA).toEqual({
      clinicId: clinicAId,
      userId: ownerBId,
      role: "doctor",
    })

    const membershipsBAndA = await testDb.admin.query<{
      clinic_id: string
      role: string
      active: boolean
    }>(
      "SELECT clinic_id::text AS clinic_id, role, active FROM public.memberships WHERE user_id = $1 ORDER BY clinic_id",
      [ownerBId],
    )
    expect(membershipsBAndA.rows).toContainEqual({
      clinic_id: clinicAId,
      role: "doctor",
      active: true,
    })
    expect(membershipsBAndA.rows).toContainEqual({
      clinic_id: clinicBId,
      role: "owner",
      active: true,
    })

    const providerInA = await testDb.admin.query<{ display_name: string }>(
      "SELECT display_name FROM public.providers WHERE clinic_id = $1 AND user_id = $2",
      [clinicAId, ownerBId],
    )
    expect(providerInA.rows).toEqual([{ display_name: "مالك تجريبي ب" }])
  })

  it("rolls back identity and membership on failure before commit, leaving the invite reusable", async () => {
    const rollbackEmail = synthEmail("atomic-rollback")
    const issued = await withTenant(
      testDb.database,
      clinicAId,
      ownerAId,
      (scope) =>
        issueStaffInvite(
          scope,
          { email: rollbackEmail, role: "accountant" },
          FIXED_CLOCK,
        ),
    )

    const failingDatabase: Database = {
      close: () => testDb.database.close(),
      transaction: (run) =>
        testDb.database.transaction(async (tx) => {
          await run(tx)
          throw new Error("simulated failure before membership commit")
        }),
    }

    await expect(
      acceptStaffInvite(
        failingDatabase,
        AUTH_CONFIG,
        {
          clinicId: clinicAId,
          token: issued.token,
          name: "محاسب تجريبي",
          password: PASSWORD,
        },
        new Headers(),
        FIXED_CLOCK,
      ),
    ).rejects.toThrow("simulated failure before membership commit")

    const strayUsers = await testDb.admin.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM public.users WHERE email = $1",
      [rollbackEmail],
    )
    const strayAccounts = await testDb.admin.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM public.accounts WHERE account_id = $1",
      [rollbackEmail],
    )
    const inviteRow = await testDb.admin.query<{ used_at: string | null }>(
      "SELECT used_at FROM public.staff_invitations WHERE clinic_id = $1 AND token_digest = $2",
      [clinicAId, createHash("sha256").update(issued.token).digest()],
    )
    expect(strayUsers.rows[0]?.count).toBe("0")
    expect(strayAccounts.rows[0]?.count).toBe("0")
    expect(inviteRow.rows[0]?.used_at).toBeNull()

    // Invite remains reusable and succeeds cleanly on retry
    const retried = await acceptStaffInvite(
      testDb.database,
      AUTH_CONFIG,
      {
        clinicId: clinicAId,
        token: issued.token,
        name: "محاسب تجريبي",
        password: PASSWORD,
      },
      new Headers(),
      FIXED_CLOCK,
    )
    expect(retried.clinicId).toBe(clinicAId)
    expect(retried.role).toBe("accountant")
  })

  it.skipIf(!isPostgresMode)(
    "serializes concurrent accepts on two physical DB connections into one success, one 410, and one membership (postgres CI only)",
    async () => {
      const raceEmail = synthEmail("concurrent-accept")
      const issued = await withTenant(
        testDb.database,
        clinicAId,
        ownerAId,
        (scope) =>
          issueStaffInvite(
            scope,
            { email: raceEmail, role: "branch_manager" },
            FIXED_CLOCK,
          ),
      )

      const firstReady = createDeferred()
      const secondReady = createDeferred()
      const pids: number[] = []
      let entered = 0

      const synchronizedDb: Database = {
        close: () => testDb.database.close(),
        transaction: (run) =>
          testDb.database.transaction(async (tx) => {
            const slot = ++entered
            const pidResult = await tx.query<{ pid: number }>(
              "SELECT pg_backend_pid() AS pid",
            )
            pids.push(Number(pidResult.rows[0]?.pid ?? 0))
            if (slot === 1) {
              firstReady.resolve()
              await secondReady.promise
            } else {
              secondReady.resolve()
              await firstReady.promise
            }
            return run(tx)
          }),
      }

      const payload = {
        clinicId: clinicAId,
        token: issued.token,
        name: "مدير فرع تجريبي",
        password: PASSWORD,
      }

      const settled = await Promise.allSettled([
        acceptStaffInvite(
          synchronizedDb,
          AUTH_CONFIG,
          payload,
          new Headers(),
          FIXED_CLOCK,
        ),
        acceptStaffInvite(
          synchronizedDb,
          AUTH_CONFIG,
          payload,
          new Headers(),
          FIXED_CLOCK,
        ),
      ])

      expect(pids).toHaveLength(2)
      expect(pids[0]).toBeGreaterThan(0)
      expect(pids[1]).toBeGreaterThan(0)
      expect(pids[0]).not.toBe(pids[1])

      const fulfilled = settled.filter(
        (result) => result.status === "fulfilled",
      )
      const rejected = settled.filter((result) => result.status === "rejected")
      expect(fulfilled).toHaveLength(1)
      expect(rejected).toHaveLength(1)
      expect(fulfilled[0]?.value.clinicId).toBe(clinicAId)
      expect(fulfilled[0]?.value.role).toBe("branch_manager")
      expect(rejected[0]?.reason).toMatchObject({
        code: "INVITE_UNAVAILABLE",
        status: 410,
      } satisfies Partial<AppError>)

      const membershipsAfterRace = await testDb.admin.query<{ count: string }>(
        "SELECT count(*)::text AS count FROM public.memberships WHERE clinic_id = $1 AND user_id = $2",
        [clinicAId, fulfilled[0]?.value.userId],
      )
      expect(membershipsAfterRace.rows[0]?.count).toBe("1")
    },
  )
})
