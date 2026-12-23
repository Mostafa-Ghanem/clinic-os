import { clinics } from "@clinic-os/db/schema/locations"
import { patients } from "@clinic-os/db/schema/patients"
import { memberships } from "@clinic-os/db/schema/staff"
import { createTestDatabase, type TestDatabase } from "@clinic-os/db/test"
import type { Id } from "@clinic-os/shared/base"
import type { Hono } from "hono"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { createApp } from "../../app.ts"
import { requirePermission } from "../../lib/guard.ts"
import { AppError, type HttpEnv } from "../../lib/http.ts"
import { type AuthConfig, createIdentity, signIn } from "../auth/instance.ts"
import { registerMedicalAccessRoutes } from "./routes.ts"
import { recordMedicalAccess } from "./service.ts"

function id(n: number): Id {
  return `018f0f0f-0000-7000-8000-${n.toString(16).padStart(12, "0")}`
}

const CLINIC_A = id(0xf001)
const CLINIC_B = id(0xf002)
const PATIENT_A = id(0xf501)
const TRUSTED_ORIGIN = "https://clinic.example.test"
const PASSWORD = "Synthetic-medical-password-123"
const authConfig: AuthConfig = {
  trustedOrigin: TRUSTED_ORIGIN,
  secret: "synthetic-medical-secret-with-32-characters",
}
const email = (local: string) =>
  `${local}${String.fromCharCode(64)}example.test`
const historyA = `/v1/clinics/${CLINIC_A}/patients/${PATIENT_A}/medical-access`
const probeA = `/v1/clinics/${CLINIC_A}/patients/${PATIENT_A}`

function toCookieHeader(setCookies: readonly string[]): string {
  return setCookies
    .map((cookie) => cookie.split(";", 1)[0] ?? "")
    .filter((pair) => pair.length > 0)
    .join("; ")
}

let testDb: TestDatabase
const clockNow = Date.parse("2026-01-05T10:00:00.000Z")
let counter = 0x9000

function nextId(): Id {
  counter += 1
  return id(counter)
}

describe("medical access history", () => {
  const cookies: Record<string, string> = {}
  const userIds: Record<string, Id> = {}
  let app: ReturnType<typeof createApp>

  async function get(path: string, cookie: string | null) {
    const headers = new Headers({ origin: TRUSTED_ORIGIN })
    if (cookie !== null) headers.set("cookie", cookie)
    return app.request(path, { headers })
  }

  async function auditRows(): Promise<number> {
    const result = await testDb.admin.query<{ n: string }>(
      "SELECT count(*)::text AS n FROM audit_log WHERE clinic_id = $1 AND entity = 'medical_file_view'",
      [CLINIC_A],
    )
    return Number(result.rows[0]?.n ?? 0)
  }

  beforeAll(async () => {
    testDb = await createTestDatabase()
    const probeDeps = { database: testDb.database, config: authConfig }
    app = createApp({
      logger: () => {},
      mountFeatures: (instance: Hono<HttpEnv>) => {
        // Probe routes stand in for clinical GETs owned by other packets.
        instance.get(
          `/v1/clinics/:clinicId/patients/:patientId/clinical-probe`,
          requirePermission(
            "medical:read",
            probeDeps,
            async (context, scope) => {
              await recordMedicalAccess(
                scope,
                PATIENT_A,
                "health",
                () => new Date(clockNow),
                nextId,
              )
              return context.json({ data: { ok: true } })
            },
          ),
        )
        instance.get(
          `/v1/clinics/:clinicId/patients/:patientId/attachment-probe`,
          requirePermission(
            "medical:read",
            probeDeps,
            async (context, scope) => {
              await recordMedicalAccess(
                scope,
                PATIENT_A,
                "attachment_download",
                () => new Date(clockNow),
                nextId,
              )
              // Bytes are unavailable after the authorized metadata read.
              return context.json({ error: { code: "NOT_FOUND" } }, 404)
            },
          ),
        )
        instance.get(
          `/v1/clinics/:clinicId/patients/:patientId/throwing-probe`,
          requirePermission(
            "medical:read",
            probeDeps,
            async (_context, scope) => {
              await recordMedicalAccess(
                scope,
                PATIENT_A,
                "attachment_download",
                () => new Date(clockNow),
                nextId,
              )
              throw new AppError("NOT_FOUND")
            },
          ),
        )
        instance.get(
          `/v1/clinics/:clinicId/patients/:patientId/failing-probe`,
          requirePermission(
            "medical:read",
            probeDeps,
            async (context, scope) => {
              await recordMedicalAccess(
                scope,
                PATIENT_A,
                "health",
                () => new Date(clockNow),
                () => "not-a-uuid" as Id,
              )
              return context.json({ data: { content: "must not leak" } })
            },
          ),
        )
        registerMedicalAccessRoutes(instance, probeDeps)
      },
    })

    const people = [
      ["owner-a", "مالك أ"],
      ["doctor-a", "طبيب أ"],
      ["nurse-a", "ممرضة أ"],
      ["secretary-a", "سكرتيرة أ"],
      ["owner-b", "مالك ب"],
    ] as const
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      for (const [local, name] of people) {
        const identity = await createIdentity(tx, authConfig, {
          name,
          email: email(`med-${local}`),
          password: PASSWORD,
        })
        const signed = await signIn(
          tx,
          authConfig,
          { email: identity.email, password: PASSWORD },
          new Headers({ origin: TRUSTED_ORIGIN }),
        )
        cookies[local] = toCookieHeader(signed.cookies)
        userIds[local] = identity.id
      }
    })

    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_A)
      await tx.orm
        .insert(clinics)
        .values({ id: CLINIC_A, name: "عيادة أ", slug: "med-a" })
      await tx.orm.insert(memberships).values([
        {
          id: id(0xf701),
          clinicId: CLINIC_A,
          userId: userIds["owner-a"] ?? "",
          role: "owner",
        },
        {
          id: id(0xf702),
          clinicId: CLINIC_A,
          userId: userIds["doctor-a"] ?? "",
          role: "doctor",
        },
        {
          id: id(0xf703),
          clinicId: CLINIC_A,
          userId: userIds["nurse-a"] ?? "",
          role: "nurse",
        },
        {
          id: id(0xf704),
          clinicId: CLINIC_A,
          userId: userIds["secretary-a"] ?? "",
          role: "secretary",
        },
      ])
      await tx.orm.insert(patients).values({
        id: PATIENT_A,
        clinicId: CLINIC_A,
        fullName: "مريض",
        fullNameNormalized: "مريض",
        sex: "unknown",
      })
    })
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_B)
      await tx.orm
        .insert(clinics)
        .values({ id: CLINIC_B, name: "عيادة ب", slug: "med-b" })
      await tx.orm.insert(memberships).values({
        id: id(0xf705),
        clinicId: CLINIC_B,
        userId: userIds["owner-b"] ?? "",
        role: "owner",
      })
    })
  })

  afterAll(async () => {
    await testDb.close()
  })

  it("records one row per successful clinical read with the actor and source", async () => {
    expect((await get(historyA, null)).status).toBe(401)
    expect((await get(historyA, cookies["doctor-a"] ?? null)).status).toBe(403)

    const before = await auditRows()
    const doctor = await get(
      `${probeA}/clinical-probe`,
      cookies["doctor-a"] ?? null,
    )
    expect(doctor.status).toBe(200)
    expect(await auditRows()).toBe(before + 1)

    const nurse = await get(
      `${probeA}/clinical-probe`,
      cookies["nurse-a"] ?? null,
    )
    expect(nurse.status).toBe(200)
    expect(await auditRows()).toBe(before + 2)

    const denied = await get(
      `${probeA}/clinical-probe`,
      cookies["secretary-a"] ?? null,
    )
    expect(denied.status).toBe(403)
    expect(await auditRows()).toBe(before + 2)

    const history = await get(historyA, cookies["owner-a"] ?? null)
    expect(history.status).toBe(200)
    const body = (await history.json()) as {
      data: Array<{ actorId: string; source: string }>
      total: number
    }
    expect(body.total).toBe(2)
    expect(body.data.map((row) => row.actorId).sort()).toEqual(
      [userIds["doctor-a"], userIds["nurse-a"]].sort(),
    )
    expect(body.data.every((row) => row.source === "health")).toBe(true)
  })

  it("records an access attempt when attachment bytes are missing", async () => {
    const attempt = await get(
      `${probeA}/attachment-probe`,
      cookies["doctor-a"] ?? null,
    )
    expect(attempt.status).toBe(404)
    const history = await get(
      `${historyA}?pageSize=1`,
      cookies["owner-a"] ?? null,
    )
    const body = (await history.json()) as {
      data: Array<{ source: string }>
      total: number
      page: number
      pageSize: number
    }
    expect(body).toMatchObject({ total: 3, page: 1, pageSize: 1 })
    const all = await get(
      `${historyA}?pageSize=100`,
      cookies["owner-a"] ?? null,
    )
    const allBody = (await all.json()) as { data: Array<{ source: string }> }
    expect(allBody.data[0]?.source).toBe("attachment_download")
  })

  it("aborts the protected response when the audit insert fails", async () => {
    const before = await auditRows()
    const response = await get(
      `${probeA}/failing-probe`,
      cookies["doctor-a"] ?? null,
    )
    expect(response.status).toBe(500)
    const text = await response.text()
    expect(text).not.toContain("must not leak")
    expect(text).toContain("INTERNAL_ERROR")
    expect(await auditRows()).toBe(before)
  })

  it("counts rows exactly on success, 404 and throw paths", async () => {
    const count = () => auditRows()
    const start = await count()
    const ok = await get(`${probeA}/clinical-probe`, cookies["nurse-a"] ?? null)
    expect(ok.status).toBe(200)
    expect(await count()).toBe(start + 1)
    const missing = await get(
      `${probeA}/attachment-probe`,
      cookies["doctor-a"] ?? null,
    )
    expect(missing.status).toBe(404)
    const afterMissing = await count()
    const thrown = await get(
      `${probeA}/throwing-probe`,
      cookies["doctor-a"] ?? null,
    )
    expect(thrown.status).toBe(404)
    const afterThrow = await count()
    expect(afterMissing).toBe(start + 2)
    expect(afterThrow).toBe(afterMissing)
  })

  it("keeps histories per clinic and hides unknown patients", async () => {
    const foreign = await get(
      `/v1/clinics/${CLINIC_B}/patients/${PATIENT_A}/medical-access`,
      cookies["owner-b"] ?? null,
    )
    expect(foreign.status).toBe(404)
    const crossRoute = await get(historyA, cookies["owner-b"] ?? null)
    expect(crossRoute.status).toBe(403)
    const missing = await get(
      `/v1/clinics/${CLINIC_A}/patients/${id(0xfff0)}/medical-access`,
      cookies["owner-a"] ?? null,
    )
    expect(missing.status).toBe(404)
  })

  it("returns only the four public fields and drops rogue legacy diff keys", async () => {
    await testDb.admin.query(
      `INSERT INTO audit_log (id, clinic_id, actor_id, entity, entity_id, action, diff_json)
       VALUES ($1, $2, $3, 'medical_file_view', $4, 'create', $5::jsonb)`,
      [
        nextId(),
        CLINIC_A,
        userIds["doctor-a"],
        PATIENT_A,
        JSON.stringify({
          source: "visits",
          fullName: "اسم مكشوف",
          phone: "+201000000002",
        }),
      ],
    )
    const response = await get(
      `${historyA}?pageSize=100`,
      cookies["owner-a"] ?? null,
    )
    const text = await response.text()
    expect(text).not.toContain("اسم مكشوف")
    expect(text).not.toContain("+201000000002")
    const body = JSON.parse(text) as { data: Array<Record<string, unknown>> }
    for (const row of body.data) {
      expect(Object.keys(row).sort()).toEqual([
        "actorId",
        "createdAt",
        "id",
        "source",
      ])
    }
  })
})
