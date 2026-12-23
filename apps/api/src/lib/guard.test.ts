import { branches, clinics } from "@clinic-os/db/schema/locations"
import { patients } from "@clinic-os/db/schema/patients"
import { memberships } from "@clinic-os/db/schema/staff"
import { createTestDatabase, type TestDatabase } from "@clinic-os/db/test"
import type { Permission } from "@clinic-os/shared/permissions"
import { eq } from "drizzle-orm"
import { Hono } from "hono"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import {
  type AuthConfig,
  createIdentity,
  signIn,
} from "../modules/auth/instance.ts"
import { requirePermission } from "./guard.ts"
import { type HttpEnv, notFound, onError, requestContext } from "./http.ts"

const CLINIC_A = "018f0f0f-0000-7000-8000-000000000001"
const CLINIC_B = "018f0f0f-0000-7000-8000-000000000002"

const MEMBERSHIP_DOC_A = "018f0f0f-0000-7000-8000-00000000e101"
const MEMBERSHIP_SEC_A = "018f0f0f-0000-7000-8000-00000000e102"
const MEMBERSHIP_DOC_B = "018f0f0f-0000-7000-8000-00000000e103"

const PATIENT_A = "018f0f0f-0000-7000-8000-00000000e201"
const PATIENT_B = "018f0f0f-0000-7000-8000-00000000e202"
const BRANCH_ROLLBACK_1 = "018f0f0f-0000-7000-8000-00000000e301"
const BRANCH_ROLLBACK_2 = "018f0f0f-0000-7000-8000-00000000e302"

const TRUSTED_ORIGIN = "https://clinic.example.test"
const PASSWORD = "Synthetic-guard-password-123"
const authConfig: AuthConfig = {
  trustedOrigin: TRUSTED_ORIGIN,
  secret: "synthetic-guard-secret-with-32-characters",
}

const email = (local: string) =>
  `${local}${String.fromCharCode(64)}example.test`

function toCookieHeader(setCookies: readonly string[]): string {
  return setCookies
    .map((cookie) => cookie.split(";", 1)[0] ?? "")
    .filter((pair) => pair.length > 0)
    .join("; ")
}

describe("transactional requirePermission route guard", () => {
  let testDb: TestDatabase
  let doctorACookie: string
  let secretaryACookie: string
  let doctorBCookie: string

  beforeAll(async () => {
    testDb = await createTestDatabase()

    const [docA, secA, docB] = await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      const createdDocA = await createIdentity(tx, authConfig, {
        name: "طبيب أ",
        email: email("guard-doc-a"),
        password: PASSWORD,
      })
      const createdSecA = await createIdentity(tx, authConfig, {
        name: "سكرتيرة أ",
        email: email("guard-sec-a"),
        password: PASSWORD,
      })
      const createdDocB = await createIdentity(tx, authConfig, {
        name: "طبيب ب",
        email: email("guard-doc-b"),
        password: PASSWORD,
      })
      return [createdDocA, createdSecA, createdDocB] as const
    })

    const headers = new Headers({ origin: TRUSTED_ORIGIN })
    const [sigDocA, sigSecA, sigDocB] = await testDb.database.transaction(
      async (tx) => {
        await tx.setRole("clinic_auth")
        return [
          await signIn(
            tx,
            authConfig,
            { email: docA.email, password: PASSWORD },
            headers,
          ),
          await signIn(
            tx,
            authConfig,
            { email: secA.email, password: PASSWORD },
            headers,
          ),
          await signIn(
            tx,
            authConfig,
            { email: docB.email, password: PASSWORD },
            headers,
          ),
        ] as const
      },
    )

    doctorACookie = toCookieHeader(sigDocA.cookies)
    secretaryACookie = toCookieHeader(sigSecA.cookies)
    doctorBCookie = toCookieHeader(sigDocB.cookies)

    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_A)

      await tx.orm.insert(clinics).values({
        id: CLINIC_A,
        name: "عيادة تجريبية أ",
        slug: "demo-a",
      })
      await tx.orm.insert(memberships).values([
        {
          id: MEMBERSHIP_DOC_A,
          clinicId: CLINIC_A,
          userId: docA.id,
          role: "doctor",
        },
        {
          id: MEMBERSHIP_SEC_A,
          clinicId: CLINIC_A,
          userId: secA.id,
          role: "secretary",
        },
      ])
      await tx.orm.insert(patients).values({
        id: PATIENT_A,
        clinicId: CLINIC_A,
        fullName: "مريض أ",
        fullNameNormalized: "مريض ا",
        sex: "unknown",
      })
    })

    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_B)

      await tx.orm.insert(clinics).values({
        id: CLINIC_B,
        name: "عيادة تجريبية ب",
        slug: "demo-b",
      })
      await tx.orm.insert(memberships).values({
        id: MEMBERSHIP_DOC_B,
        clinicId: CLINIC_B,
        userId: docB.id,
        role: "doctor",
      })
      await tx.orm.insert(patients).values({
        id: PATIENT_B,
        clinicId: CLINIC_B,
        fullName: "مريض ب",
        fullNameNormalized: "مريض ب",
        sex: "unknown",
      })
    })
  })

  afterAll(async () => {
    await testDb?.close()
  })

  function createGuardedApp(
    onHandlerCall?: () => void,
    customHandler?: (
      context: Parameters<Parameters<typeof requirePermission>[2]>[0],
      scope: Parameters<Parameters<typeof requirePermission>[2]>[1],
    ) => Response | Promise<Response>,
  ) {
    const app = new Hono<HttpEnv>()
    app.use(
      "*",
      requestContext(
        () => {},
        undefined,
        () => 0,
      ),
    )
    app.onError(onError)
    app.notFound(notFound)

    app.get(
      "/v1/clinics/:clinicId/medical",
      requirePermission(
        "medical:read",
        { database: testDb.database, config: authConfig },
        async (context, scope) => {
          onHandlerCall?.()
          if (customHandler !== undefined) {
            return customHandler(context, scope)
          }
          const visiblePatients = await scope.orm
            .select({ id: patients.id })
            .from(patients)
          return context.json({
            data: {
              clinicId: scope.clinicId,
              role: scope.role,
              patientIds: visiblePatients.map((row) => row.id),
            },
          })
        },
      ),
    )

    return app
  }

  it("returns 401 without session and leaves the handler untouched", async () => {
    let handlerCalled = false
    const app = createGuardedApp(() => {
      handlerCalled = true
    })

    const res = await app.request(`/v1/clinics/${CLINIC_A}/medical`)
    expect(res.status).toBe(401)
    expect(handlerCalled).toBe(false)
  })

  it("returns 403 for clinic A secretary on medical:read and leaves the handler untouched", async () => {
    let handlerCalled = false
    const app = createGuardedApp(() => {
      handlerCalled = true
    })

    const res = await app.request(`/v1/clinics/${CLINIC_A}/medical`, {
      headers: { cookie: secretaryACookie },
    })
    expect(res.status).toBe(403)
    expect(handlerCalled).toBe(false)
  })

  it("returns 403 for clinic B doctor requesting clinic A route and leaves the handler untouched", async () => {
    let handlerCalled = false
    const app = createGuardedApp(() => {
      handlerCalled = true
    })

    const res = await app.request(`/v1/clinics/${CLINIC_A}/medical`, {
      headers: { cookie: doctorBCookie },
    })
    expect(res.status).toBe(403)
    expect(handlerCalled).toBe(false)
  })

  it("returns 200 with DB-backed clinical query for clinic A doctor", async () => {
    let handlerCalled = false
    const app = createGuardedApp(() => {
      handlerCalled = true
    })

    const res = await app.request(`/v1/clinics/${CLINIC_A}/medical`, {
      headers: { cookie: doctorACookie },
    })
    expect(res.status).toBe(200)
    expect(handlerCalled).toBe(true)
    await expect(res.json()).resolves.toEqual({
      data: {
        clinicId: CLINIC_A,
        role: "doctor",
        patientIds: [PATIENT_A],
      },
    })
  })

  it("rejects malformed clinicId with 400 and unknown permission values via parsing", async () => {
    const app = createGuardedApp()
    const res = await app.request("/v1/clinics/not-a-uuid/medical", {
      headers: { cookie: doctorACookie },
    })
    expect(res.status).toBe(400)

    expect(() =>
      requirePermission(
        "unknown:permission" as Permission,
        { database: testDb.database, config: authConfig },
        async (context) => context.json({ data: true }),
      ),
    ).toThrow()
  })

  it("rolls back DB writes when a guarded handler throws deliberately", async () => {
    const app = createGuardedApp(undefined, async (_context, scope) => {
      await scope.orm.insert(branches).values({
        id: BRANCH_ROLLBACK_1,
        clinicId: CLINIC_A,
        name: "فرع متراجع",
      })
      throw new Error("deliberate-secret-failure")
    })

    const res = await app.request(`/v1/clinics/${CLINIC_A}/medical`, {
      headers: { cookie: doctorACookie },
    })
    expect(res.status).toBe(500)
    const bodyText = await res.text()
    expect(bodyText).not.toContain("deliberate-secret-failure")
    expect(bodyText).toContain("errors.internal")

    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_A)
      const persisted = await tx.orm
        .select()
        .from(branches)
        .where(eq(branches.id, BRANCH_ROLLBACK_1))
      expect(persisted).toHaveLength(0)
    })
  })

  it("maps SQLSTATE 40P01, 40001, and 55P03 (plain and wrapped cause) to 409 CONFLICT after rollback", async () => {
    const cases: Array<() => Error> = [
      () => Object.assign(new Error("deadlock"), { code: "40P01" }),
      () =>
        new Error("drizzle wrapper", {
          cause: Object.assign(new Error("deadlock"), { code: "40P01" }),
        }),
      () => Object.assign(new Error("serialization"), { code: "40001" }),
      () =>
        new Error("drizzle wrapper", {
          cause: Object.assign(new Error("lock_not_available"), {
            code: "55P03",
          }),
        }),
    ]

    for (const makeError of cases) {
      const app = createGuardedApp(undefined, async (_context, scope) => {
        await scope.orm.insert(branches).values({
          id: BRANCH_ROLLBACK_2,
          clinicId: CLINIC_A,
          name: "فرع سباق",
        })
        throw makeError()
      })

      const res = await app.request(`/v1/clinics/${CLINIC_A}/medical`, {
        headers: { cookie: doctorACookie },
      })
      expect(res.status).toBe(409)
      await expect(res.json()).resolves.toMatchObject({
        error: {
          code: "CONFLICT",
          messageKey: "errors.conflict",
        },
      })

      await testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        const persisted = await tx.orm
          .select()
          .from(branches)
          .where(eq(branches.id, BRANCH_ROLLBACK_2))
        expect(persisted).toHaveLength(0)
      })
    }
  })

  it("keeps unmapped DB errors like SQLSTATE 23505 as 500 INTERNAL_ERROR", async () => {
    const app = createGuardedApp(undefined, async () => {
      throw Object.assign(new Error("unique violation"), { code: "23505" })
    })

    const res = await app.request(`/v1/clinics/${CLINIC_A}/medical`, {
      headers: { cookie: doctorACookie },
    })
    expect(res.status).toBe(500)
    await expect(res.json()).resolves.toMatchObject({
      error: {
        code: "INTERNAL_ERROR",
        messageKey: "errors.internal",
      },
    })
  })
})
