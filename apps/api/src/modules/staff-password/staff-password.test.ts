import type { Database } from "@clinic-os/db/db"
import { auditLog } from "@clinic-os/db/schema/audit"
import { accounts } from "@clinic-os/db/schema/auth"
import { clinics } from "@clinic-os/db/schema/locations"
import { memberships, users } from "@clinic-os/db/schema/staff"
import { createTestDatabase, type TestDatabase } from "@clinic-os/db/test"
import type { Id } from "@clinic-os/shared/base"
import { hashPassword } from "better-auth/crypto"
import { eq } from "drizzle-orm"
import { drizzle } from "drizzle-orm/pg-proxy"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { createApp } from "../../app.ts"
import {
  type AuthConfig,
  createIdentity,
  readSession,
  signIn,
} from "../auth/instance.ts"
import { resetOwnerPassword } from "./operator.ts"
import { registerStaffPasswordRoutes } from "./routes.ts"
import { consumeStaffReset, RESET_TTL_MS } from "./service.ts"

function id(n: number): Id {
  return `018f0f0f-0000-7000-8000-${n.toString(16).padStart(12, "0")}`
}

const CLINIC_A = id(0xc001)
const CLINIC_B = id(0xc002)
const DOCTOR_A = id(0xc103) // managed by clinic A
const MEMBERSHIP_DOCTOR_A = id(0xc201)
const MEMBERSHIP_SHARED_A = id(0xc202)
const MEMBERSHIP_SHARED_B = id(0xc203)
const MEMBERSHIP_OWNER_A = id(0xc204)
const MEMBERSHIP_OWNER_B = id(0xc205)
const MEMBERSHIP_NONMEMBER = id(0xc299)
const CREDENTIAL_DOCTOR = id(0xc301)
const TRUSTED_ORIGIN = "https://clinic.example.test"
const PASSWORD = "Synthetic-staff-password-123"
const NEW_PASSWORD = "Synthetic-replacement-456"
const authConfig: AuthConfig = {
  trustedOrigin: TRUSTED_ORIGIN,
  secret: "synthetic-staff-password-secret-32-characters",
}
const email = (local: string) =>
  `${local}${String.fromCharCode(64)}example.test`
const T0 = "2026-12-23T10:00:00.000Z"
const isPostgresMode =
  process.env.CLINIC_DB_MODE?.trim() === "postgres" ||
  Boolean(process.env.CLINIC_TEST_ADMIN_URL?.trim())

let testDb: TestDatabase
let app: ReturnType<typeof createApp>
let now = new Date(T0)
let counter = 0x9000
const newId = () => {
  counter += 1
  return id(counter)
}
const deps = { clock: () => now, newId }

function toCookieHeader(setCookies: readonly string[]): string {
  return setCookies
    .map((cookie) => cookie.split(";", 1)[0] ?? "")
    .filter((pair) => pair.length > 0)
    .join("; ")
}

async function sessionAlive(cookie: string): Promise<boolean> {
  return testDb.database.transaction(async (tx) => {
    await tx.setRole("clinic_auth")
    const headers = new Headers({ cookie })
    return (await readSession(tx, authConfig, headers)) !== null
  })
}

async function signInCookie(
  emailAddress: string,
  password: string,
): Promise<string> {
  return testDb.database.transaction(async (tx) => {
    await tx.setRole("clinic_auth")
    const result = await signIn(
      tx,
      authConfig,
      { email: emailAddress, password },
      new Headers({ origin: TRUSTED_ORIGIN }),
    )
    return toCookieHeader(result.cookies)
  })
}

async function seedClinic(
  clinicId: Id,
  name: string,
  slug: string,
): Promise<void> {
  await testDb.database.transaction(async (tx) => {
    await tx.setRole("clinic_app")
    await tx.setLocal("app.clinic_id", clinicId)
    await tx.orm.insert(clinics).values({ id: clinicId, name, slug })
  })
}

async function seedMembership(
  clinicId: Id,
  row: { id: Id; userId: Id; role: "owner" | "doctor" | "nurse" | "secretary" },
): Promise<void> {
  await testDb.database.transaction(async (tx) => {
    await tx.setRole("clinic_app")
    await tx.setLocal("app.clinic_id", clinicId)
    await tx.orm.insert(memberships).values({ ...row, clinicId })
  })
}

async function auditRowsFor(clinicId: Id) {
  return testDb.database.transaction(async (tx) => {
    await tx.setRole("clinic_app")
    await tx.setLocal("app.clinic_id", clinicId)
    return tx.orm
      .select({
        entity: auditLog.entity,
        action: auditLog.action,
        actorId: auditLog.actorId,
        entityId: auditLog.entityId,
        diffJson: auditLog.diffJson,
      })
      .from(auditLog)
  })
}

interface SendOptions {
  readonly method?: string
  readonly cookie?: string
  readonly body?: unknown
}

function send(path: string, options: SendOptions = {}): Promise<Response> {
  const headers = new Headers({ origin: TRUSTED_ORIGIN })
  if (options.cookie !== undefined) headers.set("cookie", options.cookie)
  if (options.body !== undefined)
    headers.set("content-type", "application/json")
  return Promise.resolve(
    app.request(path, {
      method: options.method ?? "GET",
      headers,
      ...(options.body === undefined
        ? {}
        : { body: JSON.stringify(options.body) }),
    }),
  )
}

function adminDatabase(db: TestDatabase): Database {
  if (db.mode === "pglite") {
    return db.database
  }
  const orm = drizzle(async (sqlText, params, method) => {
    const result = await db.admin.query(sqlText, params)
    if (method === "all") {
      return { rows: result.rows.map((row) => Object.values(row)) }
    }
    return { rows: result.rows }
  })
  return {
    async close() {},
    transaction(run) {
      return run({
        orm,
        query: (sqlText, params) => db.admin.query(sqlText, params),
        async setRole() {},
        async setLocal() {},
      })
    },
  }
}

describe("staff password change and constrained reset", () => {
  let ownerACookie = ""
  let ownerBCookie = ""
  let ownerBId = ""
  let doctorCookie = ""
  let sharedCookie = ""
  const sharedPassword = "Synthetic-shared-pass-789"

  beforeAll(async () => {
    testDb = await createTestDatabase()
    app = createApp({
      logger: () => {},
      mountFeatures: (instance) =>
        registerStaffPasswordRoutes(instance, {
          database: testDb.database,
          config: authConfig,
          clock: deps.clock,
          newId,
        }),
    })

    const owners = await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      const a = await createIdentity(tx, authConfig, {
        name: "مالك أ",
        email: email("pw-owner-a"),
        password: PASSWORD,
      })
      const b = await createIdentity(tx, authConfig, {
        name: "مالك ب",
        email: email("pw-owner-b"),
        password: PASSWORD,
      })
      const s = await createIdentity(tx, authConfig, {
        name: "مشترك",
        email: email("pw-shared"),
        password: sharedPassword,
      })
      return { a, b, s }
    })
    await seedClinic(CLINIC_A, "عيادة أ", "pw-a")
    await seedClinic(CLINIC_B, "عيادة ب", "pw-b")

    // Owners and the unmanaged shared identity get their memberships here.
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_A)
      await tx.orm.insert(memberships).values([
        {
          id: MEMBERSHIP_OWNER_A,
          clinicId: CLINIC_A,
          userId: owners.a.id,
          role: "owner",
        },
        {
          id: MEMBERSHIP_SHARED_A,
          clinicId: CLINIC_A,
          userId: owners.s.id,
          role: "nurse",
        },
      ])
    })
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_B)
      await tx.orm.insert(memberships).values([
        {
          id: MEMBERSHIP_OWNER_B,
          clinicId: CLINIC_B,
          userId: owners.b.id,
          role: "owner",
        },
        {
          id: MEMBERSHIP_SHARED_B,
          clinicId: CLINIC_B,
          userId: owners.s.id,
          role: "nurse",
        },
      ])
    })

    // A managed nonowner is created by the clinic, bound at insert, with its own credential.
    const managedHash = await hashPassword(PASSWORD)
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      await tx.orm.insert(users).values({
        id: DOCTOR_A,
        name: "طبيب مُدار",
        email: email("pw-managed-doctor"),
        managedClinicId: CLINIC_A,
      })
      await tx.orm.insert(accounts).values({
        id: CREDENTIAL_DOCTOR,
        userId: DOCTOR_A,
        accountId: DOCTOR_A,
        providerId: "credential",
        password: managedHash,
      })
    })
    await seedMembership(CLINIC_A, {
      id: MEMBERSHIP_DOCTOR_A,
      userId: DOCTOR_A,
      role: "doctor",
    })

    ownerBId = owners.b.id
    ownerACookie = await signInCookie(email("pw-owner-a"), PASSWORD)
    ownerBCookie = await signInCookie(email("pw-owner-b"), PASSWORD)
    sharedCookie = await signInCookie(email("pw-shared"), sharedPassword)
    doctorCookie = await signInCookie(email("pw-managed-doctor"), PASSWORD)
  })

  afterAll(async () => {
    await testDb.close()
  })

  it("refuses to reset an unmanaged shared identity from either clinic, and keeps its session", async () => {
    const fromA = await send(
      `/v1/clinics/${CLINIC_A}/staff/${MEMBERSHIP_SHARED_A}/password-reset`,
      {
        method: "POST",
        cookie: ownerACookie,
      },
    )
    expect(fromA.status).toBe(404)
    const fromB = await send(
      `/v1/clinics/${CLINIC_B}/staff/${MEMBERSHIP_SHARED_B}/password-reset`,
      {
        method: "POST",
        cookie: ownerBCookie,
      },
    )
    expect(fromB.status).toBe(404)
    expect(await sessionAlive(sharedCookie)).toBe(true)
  })

  it("allows only a managed nonowner target and denies owners, nonmembers and other clinics", async () => {
    const otherClinic = await send(
      `/v1/clinics/${CLINIC_B}/staff/${MEMBERSHIP_DOCTOR_A}/password-reset`,
      {
        method: "POST",
        cookie: ownerBCookie,
      },
    )
    expect(otherClinic.status).toBe(404)
    const ownerTarget = await send(
      `/v1/clinics/${CLINIC_A}/staff/${MEMBERSHIP_OWNER_A}/password-reset`,
      {
        method: "POST",
        cookie: ownerACookie,
      },
    )
    expect(ownerTarget.status).toBe(404)
    const nonmember = await send(
      `/v1/clinics/${CLINIC_A}/staff/${MEMBERSHIP_NONMEMBER}/password-reset`,
      {
        method: "POST",
        cookie: ownerACookie,
      },
    )
    expect(nonmember.status).toBe(404)
    const nurseActor = await send(
      `/v1/clinics/${CLINIC_A}/staff/${MEMBERSHIP_DOCTOR_A}/password-reset`,
      {
        method: "POST",
        cookie: doctorCookie,
      },
    )
    expect(nurseActor.status).toBe(403)
  })

  it("keeps sessions on a wrong current password and revokes every session after a correct change", async () => {
    const sessionOne = await signInCookie(email("pw-shared"), sharedPassword)
    const sessionTwo = await signInCookie(email("pw-shared"), sharedPassword)
    const wrong = await send("/v1/auth/change-password", {
      method: "POST",
      cookie: sessionOne,
      body: {
        currentPassword: "Synthetic-wrong-000-000",
        newPassword: NEW_PASSWORD,
      },
    })
    expect(wrong.status).toBe(400)
    expect(await sessionAlive(sessionOne)).toBe(true)

    const changed = await send("/v1/auth/change-password", {
      method: "POST",
      cookie: sessionOne,
      body: { currentPassword: sharedPassword, newPassword: NEW_PASSWORD },
    })
    expect(changed.status).toBe(204)
    expect(await sessionAlive(sessionOne)).toBe(false)
    expect(await sessionAlive(sessionTwo)).toBe(false)
  })

  it("issues a reset for the managed doctor, consumes it once, revokes sessions and writes two audit rows", async () => {
    now = new Date(T0)
    const doctorSessionOne = await signInCookie(
      email("pw-managed-doctor"),
      PASSWORD,
    )
    const doctorSessionTwo = await signInCookie(
      email("pw-managed-doctor"),
      PASSWORD,
    )
    const issued = await send(
      `/v1/clinics/${CLINIC_A}/staff/${MEMBERSHIP_DOCTOR_A}/password-reset`,
      {
        method: "POST",
        cookie: ownerACookie,
      },
    )
    expect(issued.status).toBe(201)
    const body = (await issued.json()) as {
      data: { resetPath: string; expiresAt: string }
    }
    expect(body.data.resetPath).toMatch(
      /^\/staff\/reset-password#token=[A-Za-z0-9_-]{43}$/,
    )
    expect(body.data.expiresAt).toBe(
      new Date(Date.parse(T0) + RESET_TTL_MS).toISOString(),
    )
    const token = body.data.resetPath.split("token=")[1] ?? ""

    const consumed = await send("/v1/auth/staff-password-reset", {
      method: "POST",
      body: { token, newPassword: NEW_PASSWORD },
    })
    expect(consumed.status).toBe(204)
    expect(await sessionAlive(doctorSessionOne)).toBe(false)
    expect(await sessionAlive(doctorSessionTwo)).toBe(false)
    expect(
      await signInCookie(email("pw-managed-doctor"), NEW_PASSWORD),
    ).not.toBe("")

    const replay = await send("/v1/auth/staff-password-reset", {
      method: "POST",
      body: { token, newPassword: NEW_PASSWORD },
    })
    expect(replay.status).toBe(410)

    const rows = (await auditRowsFor(CLINIC_A)).filter(
      (row) => row.entity === "staff_password_reset",
    )
    expect(rows.map((row) => row.action).sort()).toEqual(["create", "update"])
    expect(rows.every((row) => row.entityId === DOCTOR_A)).toBe(true)
    const serialized = JSON.stringify(rows)
    expect(serialized).not.toContain(token)
    expect(serialized).not.toContain("@")
  })

  it("answers 410 at exactly the expiry instant and for junk tokens", async () => {
    now = new Date(T0)
    const issued = await send(
      `/v1/clinics/${CLINIC_A}/staff/${MEMBERSHIP_DOCTOR_A}/password-reset`,
      {
        method: "POST",
        cookie: ownerACookie,
      },
    )
    const body = (await issued.json()) as { data: { resetPath: string } }
    const token = body.data.resetPath.split("token=")[1] ?? ""
    now = new Date(Date.parse(T0) + RESET_TTL_MS)
    const atExpiry = await send("/v1/auth/staff-password-reset", {
      method: "POST",
      body: { token, newPassword: NEW_PASSWORD },
    })
    expect(atExpiry.status).toBe(410)
    const junk = await send("/v1/auth/staff-password-reset", {
      method: "POST",
      body: { token: "short", newPassword: NEW_PASSWORD },
    })
    expect(junk.status).toBe(410)
    now = new Date(T0)
  })

  it("rolls back password, sessions and reset state when the transaction fails after consumption", async () => {
    now = new Date(T0)
    const before = await signInCookie(email("pw-managed-doctor"), NEW_PASSWORD)
    const issued = await send(
      `/v1/clinics/${CLINIC_A}/staff/${MEMBERSHIP_DOCTOR_A}/password-reset`,
      {
        method: "POST",
        cookie: ownerACookie,
      },
    )
    const body = (await issued.json()) as { data: { resetPath: string } }
    const token = body.data.resetPath.split("token=")[1] ?? ""
    await expect(
      consumeStaffReset(
        testDb.database,
        { token, newPassword: "Synthetic-never-stored-999" },
        deps,
        {
          afterConsume: () => {
            throw new Error("injected failure")
          },
        },
      ),
    ).rejects.toThrow("injected failure")
    expect(await sessionAlive(before)).toBe(true)
    const stillLive = await send("/v1/auth/staff-password-reset", {
      method: "POST",
      body: { token, newPassword: NEW_PASSWORD },
    })
    expect(stillLive.status).toBe(204)
  })

  it("refuses a reset whose issuer has been revoked", async () => {
    now = new Date(T0)
    const issued = await send(
      `/v1/clinics/${CLINIC_A}/staff/${MEMBERSHIP_DOCTOR_A}/password-reset`,
      {
        method: "POST",
        cookie: ownerACookie,
      },
    )
    const body = (await issued.json()) as { data: { resetPath: string } }
    const token = body.data.resetPath.split("token=")[1] ?? ""
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_A)
      await tx.orm
        .update(memberships)
        .set({ active: false })
        .where(eq(memberships.id, MEMBERSHIP_OWNER_A))
    })
    const refused = await send("/v1/auth/staff-password-reset", {
      method: "POST",
      body: { token, newPassword: NEW_PASSWORD },
    })
    expect(refused.status).toBe(410)
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_A)
      await tx.orm
        .update(memberships)
        .set({ active: true })
        .where(eq(memberships.id, MEMBERSHIP_OWNER_A))
    })
  })

  it("lets the local operator replace an owner's password only", async () => {
    const operatorDb = adminDatabase(testDb)
    expect(await sessionAlive(ownerBCookie)).toBe(true)

    await resetOwnerPassword(operatorDb, {
      userId: ownerBId,
      password: NEW_PASSWORD,
    })

    expect(await sessionAlive(ownerBCookie)).toBe(false)
    await expect(signInCookie(email("pw-owner-b"), PASSWORD)).rejects.toThrow()
    const freshCookie = await signInCookie(email("pw-owner-b"), NEW_PASSWORD)
    expect(freshCookie.length).toBeGreaterThan(0)

    await expect(
      resetOwnerPassword(operatorDb, {
        userId: DOCTOR_A,
        password: NEW_PASSWORD,
      }),
    ).rejects.toThrow("not an active owner")
    await expect(
      resetOwnerPassword(operatorDb, {
        userId: "not-a-uuid",
        password: NEW_PASSWORD,
      }),
    ).rejects.toThrow("user UUID")
  })

  it.skipIf(!isPostgresMode)(
    "lets exactly one of two concurrent consumers succeed on PostgreSQL",
    async () => {
      now = new Date(T0)
      const issued = await send(
        `/v1/clinics/${CLINIC_A}/staff/${MEMBERSHIP_DOCTOR_A}/password-reset`,
        {
          method: "POST",
          cookie: ownerACookie,
        },
      )
      const body = (await issued.json()) as { data: { resetPath: string } }
      const token = body.data.resetPath.split("token=")[1] ?? ""
      const attempts = await Promise.allSettled([
        consumeStaffReset(
          testDb.database,
          { token, newPassword: NEW_PASSWORD },
          deps,
        ),
        consumeStaffReset(
          testDb.database,
          { token, newPassword: NEW_PASSWORD },
          deps,
        ),
      ])
      expect(
        attempts.filter((attempt) => attempt.status === "fulfilled"),
      ).toHaveLength(1)
    },
  )

  const CHANGE_PATH = "/v1/auth/change-password"
  const RESET_PATH = "/v1/auth/staff-password-reset"
  const WRONG = "Synthetic-wrong-000-000"
  const HOUR_MS = 60 * 60 * 1000

  function changeVia(
    instance: ReturnType<typeof createApp>,
    cookie: string,
    currentPassword: string,
  ): Promise<Response> {
    return Promise.resolve(
      instance.request(CHANGE_PATH, {
        method: "POST",
        headers: new Headers({
          origin: TRUSTED_ORIGIN,
          cookie,
          "content-type": "application/json",
        }),
        body: JSON.stringify({ currentPassword, newPassword: NEW_PASSWORD }),
      }),
    )
  }

  async function createLimitUser(local: string): Promise<string> {
    const address = email(local)
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      await createIdentity(tx, authConfig, {
        name: "مستخدم حد",
        email: address,
        password: PASSWORD,
      })
    })
    return signInCookie(address, PASSWORD)
  }

  function freshWindow(hours: number): void {
    now = new Date(Date.parse(T0) + hours * HOUR_MS)
  }

  it("refuses the sixth change attempt with 429 and Retry-After, even for the right password", async () => {
    freshWindow(3)
    const cookie = await createLimitUser("pw-limit-six")
    for (let attempt = 0; attempt < 5; attempt += 1) {
      expect((await changeVia(app, cookie, WRONG)).status).toBe(400)
    }
    const sixth = await changeVia(app, cookie, WRONG)
    expect(sixth.status).toBe(429)
    expect(sixth.headers.get("retry-after")).toBe("900")
    const body = (await sixth.json()) as { error: { code: string } }
    expect(body.error.code).toBe("RATE_LIMITED")
    expect((await changeVia(app, cookie, PASSWORD)).status).toBe(429)
    expect(await sessionAlive(cookie)).toBe(true)
    const again = await signInCookie(email("pw-limit-six"), PASSWORD)
    expect(again.length).toBeGreaterThan(0)
  })

  it("keeps the count across a restarted service instance", async () => {
    freshWindow(4)
    const cookie = await createLimitUser("pw-limit-restart")
    for (let attempt = 0; attempt < 3; attempt += 1) {
      expect((await changeVia(app, cookie, WRONG)).status).toBe(400)
    }
    const restarted = createApp({
      logger: () => {},
      mountFeatures: (instance) =>
        registerStaffPasswordRoutes(instance, {
          database: testDb.database,
          config: authConfig,
          clock: deps.clock,
          newId,
        }),
    })
    expect((await changeVia(restarted, cookie, WRONG)).status).toBe(400)
    expect((await changeVia(restarted, cookie, WRONG)).status).toBe(400)
    expect((await changeVia(restarted, cookie, PASSWORD)).status).toBe(429)
  })

  it("counts two simultaneous wrong attempts", async () => {
    freshWindow(5)
    const cookie = await createLimitUser("pw-limit-race")
    const pair = await Promise.all([
      changeVia(app, cookie, WRONG),
      changeVia(app, cookie, WRONG),
    ])
    expect(pair.map((response) => response.status)).toEqual([400, 400])
    for (let attempt = 0; attempt < 3; attempt += 1) {
      expect((await changeVia(app, cookie, WRONG)).status).toBe(400)
    }
    expect((await changeVia(app, cookie, WRONG)).status).toBe(429)
  })

  it("leaves another account untouched and clears the count after a success", async () => {
    freshWindow(6)
    const cookieX = await createLimitUser("pw-limit-x")
    const cookieY = await createLimitUser("pw-limit-y")
    for (let attempt = 0; attempt < 4; attempt += 1) {
      expect((await changeVia(app, cookieX, WRONG)).status).toBe(400)
    }
    expect((await changeVia(app, cookieY, WRONG)).status).toBe(400)
    expect((await changeVia(app, cookieX, PASSWORD)).status).toBe(204)

    const cookieX2 = await signInCookie(email("pw-limit-x"), NEW_PASSWORD)
    for (let attempt = 0; attempt < 4; attempt += 1) {
      expect((await changeVia(app, cookieX2, WRONG)).status).toBe(400)
    }
  })

  it("refuses the 21st reset use from one address and leaves another address unaffected", async () => {
    freshWindow(7)
    const resetFrom = (ip: string) =>
      Promise.resolve(
        app.request(
          RESET_PATH,
          {
            method: "POST",
            headers: new Headers({
              origin: TRUSTED_ORIGIN,
              "content-type": "application/json",
            }),
            body: JSON.stringify({ token: "junk", newPassword: NEW_PASSWORD }),
          },
          { incoming: { socket: { remoteAddress: ip } } },
        ),
      )
    for (let attempt = 0; attempt < 20; attempt += 1) {
      expect((await resetFrom("203.0.113.9")).status).toBe(410)
    }
    const limited = await resetFrom("203.0.113.9")
    expect(limited.status).toBe(429)
    expect(limited.headers.get("retry-after")).toBe("900")
    expect((await resetFrom("203.0.113.10")).status).toBe(410)
  })
})
