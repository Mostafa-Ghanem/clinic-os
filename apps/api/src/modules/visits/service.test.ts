import { branches, clinics } from "@clinic-os/db/schema/locations"
import { patients } from "@clinic-os/db/schema/patients"
import { appointments } from "@clinic-os/db/schema/scheduling"
import { services } from "@clinic-os/db/schema/services"
import { memberships, providers } from "@clinic-os/db/schema/staff"
import { createTestDatabase, type TestDatabase } from "@clinic-os/db/test"
import type { Id } from "@clinic-os/shared/base"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { type TenantContext, withTenant } from "../../lib/tenancy.ts"
import { createVisitsService } from "./service.ts"

const isPostgresMode =
  process.env.CLINIC_DB_MODE?.trim() === "postgres" ||
  Boolean(process.env.CLINIC_TEST_ADMIN_URL?.trim())

function id(n: number): Id {
  return `018f0f0f-0000-7000-8000-${n.toString(16).padStart(12, "0")}`
}

const CLINIC_A = id(0x7a01)
const CLINIC_B = id(0x7a02)
const USER_OWNER = id(0x7a11)
const USER_DOC = id(0x7a12)
const USER_DOC2 = id(0x7a13)
const USER_NURSE = id(0x7a14)
const USER_OWNER_B = id(0x7a15)
const PROV_A = id(0x7a21)
const PROV_A2 = id(0x7a22)
const BRANCH_A = id(0x7a31)
const SERVICE_A = id(0x7a41)
const P1 = id(0x7a51)
const P2 = id(0x7a52)
const P_B = id(0x7a53)
const APPT_RUN = id(0x7a61)
const APPT_BOOK = id(0x7a62)
const APPT_P2 = id(0x7a63)
const ICD_CODE = "Z99.0000"
const CLOCK = "2026-01-05T10:00:00.000Z"

let testDb: TestDatabase
let nextCounter = 0x7b00
let failIds = false
const failingIds = () => "not-a-uuid" as Id

function freshId(): Id {
  if (failIds) return failingIds()
  nextCounter += 1
  return id(nextCounter)
}

const service = createVisitsService({
  clock: () => new Date(CLOCK),
  newId: freshId,
})
const EMPTY_VITALS = {
  bpSys: null,
  bpDia: null,
  pulse: null,
  tempC: null,
  spo2: null,
  weightKg: null,
  heightCm: null,
}

function appointmentRow(
  appointmentId: Id,
  patientId: Id,
  providerId: Id,
  status: "booked" | "in_room" | "done",
  startsAt: string,
  bookingCode: string,
) {
  return {
    id: appointmentId,
    clinicId: CLINIC_A,
    patientId,
    providerId,
    serviceId: SERVICE_A,
    branchId: BRANCH_A,
    startsAt,
    endsAt: new Date(new Date(startsAt).getTime() + 30 * 60_000).toISOString(),
    status,
    source: "phone" as const,
    bookingCode,
  }
}

async function count(sql: string, params: unknown[] = []): Promise<number> {
  const result = await testDb.admin.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM (${sql}) AS q`,
    params,
  )
  return Number(result.rows[0]?.n ?? 0)
}

async function visitRow(visitId: Id) {
  const result = await testDb.admin.query<{
    version: number
    complaint: string | null
  }>("SELECT version, complaint FROM visits WHERE id = $1", [visitId])
  return result.rows[0]
}

describe("visit writes and revisions", () => {
  let visitId = ""

  beforeAll(async () => {
    testDb = await createTestDatabase()
    // Users belong to the auth schema, so the privileged connection creates them.
    for (const [uid, name, mail] of [
      [USER_OWNER, "مالك", "vis-owner@example.test"],
      [USER_DOC, "طبيب", "vis-doc@example.test"],
      [USER_DOC2, "طبيب ٢", "vis-doc2@example.test"],
      [USER_NURSE, "ممرضة", "vis-nurse@example.test"],
      [USER_OWNER_B, "مالك ب", "vis-owner-b@example.test"],
    ] as const) {
      await testDb.admin.query(
        "INSERT INTO users (id, name, email) VALUES ($1, $2, $3)",
        [uid, name, mail],
      )
    }
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_A)
      await tx.orm
        .insert(clinics)
        .values({ id: CLINIC_A, name: "عيادة أ", slug: "visit-a" })
    })
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_B)
      await tx.orm
        .insert(clinics)
        .values({ id: CLINIC_B, name: "عيادة ب", slug: "visit-b" })
    })
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_A)
      await tx.orm.insert(memberships).values([
        {
          id: id(0x7a71),
          clinicId: CLINIC_A,
          userId: USER_OWNER,
          role: "owner",
        },
        {
          id: id(0x7a72),
          clinicId: CLINIC_A,
          userId: USER_DOC,
          role: "doctor",
        },
        {
          id: id(0x7a73),
          clinicId: CLINIC_A,
          userId: USER_DOC2,
          role: "doctor",
        },
        {
          id: id(0x7a74),
          clinicId: CLINIC_A,
          userId: USER_NURSE,
          role: "nurse",
        },
      ])
      await tx.orm.insert(providers).values([
        {
          id: PROV_A,
          clinicId: CLINIC_A,
          userId: USER_DOC,
          displayName: "د. أ",
        },
        {
          id: PROV_A2,
          clinicId: CLINIC_A,
          userId: USER_DOC2,
          displayName: "د. أ٢",
        },
      ])
      await tx.orm
        .insert(branches)
        .values({ id: BRANCH_A, clinicId: CLINIC_A, name: "فرع أ" })
      await tx.orm.insert(services).values({
        id: SERVICE_A,
        clinicId: CLINIC_A,
        nameAr: "كشف",
        kind: "consultation",
        durationMin: 30,
        pricePiastres: 10000,
      })
      await tx.orm.insert(patients).values([
        {
          id: P1,
          clinicId: CLINIC_A,
          fullName: "مريض أول",
          fullNameNormalized: "مريض أول",
          sex: "unknown",
        },
        {
          id: P2,
          clinicId: CLINIC_A,
          fullName: "مريض ثان",
          fullNameNormalized: "مريض ثان",
          sex: "unknown",
        },
      ])
      await tx.orm
        .insert(appointments)
        .values([
          appointmentRow(
            APPT_RUN,
            P1,
            PROV_A,
            "in_room",
            "2026-01-05T08:00:00.000Z",
            "VISRUN000001",
          ),
          appointmentRow(
            APPT_BOOK,
            P1,
            PROV_A,
            "booked",
            "2026-01-05T09:00:00.000Z",
            "VISBOOK00001",
          ),
          appointmentRow(
            APPT_P2,
            P2,
            PROV_A,
            "in_room",
            "2026-01-05T10:00:00.000Z",
            "VISP20000001",
          ),
        ])
    })
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_B)
      await tx.orm.insert(memberships).values({
        id: id(0x7a75),
        clinicId: CLINIC_B,
        userId: USER_OWNER_B,
        role: "owner",
      })
      await tx.orm.insert(patients).values({
        id: P_B,
        clinicId: CLINIC_B,
        fullName: "مريض ب",
        fullNameNormalized: "مريض ب",
        sex: "unknown",
      })
    })
    await testDb.admin.query(
      "INSERT INTO public.icd10_codes (code, label_en, label_ar, search_text) VALUES ($1, $2, $3, $4)",
      [ICD_CODE, "Synthetic test code", null, "synthetic test code"],
    )
  })

  afterAll(async () => {
    await testDb.close()
  })

  const asA = <T>(userId: Id, work: (scope: TenantContext) => Promise<T>) =>
    withTenant(testDb.database, CLINIC_A, userId, work)

  it("creates version 1 with one audit row and rejects a second visit for the same appointment", async () => {
    const created = await asA(USER_OWNER, (scope) =>
      service.create(scope, P1, {
        providerId: PROV_A,
        appointmentId: APPT_RUN,
      }),
    )
    expect(created).toMatchObject({
      view: "full",
      version: 1,
      providerName: "د. أ",
      complaint: null,
    })
    visitId = created.id
    expect(
      await count(
        "SELECT id FROM audit_log WHERE entity = 'visit' AND entity_id = $1",
        [visitId],
      ),
    ).toBe(1)
    await expect(
      asA(USER_OWNER, (scope) =>
        service.create(scope, P1, {
          providerId: PROV_A,
          appointmentId: APPT_RUN,
        }),
      ),
    ).rejects.toMatchObject({ code: "CONFLICT" })
    await expect(
      asA(USER_OWNER, (scope) =>
        service.create(scope, P1, {
          providerId: PROV_A,
          appointmentId: APPT_BOOK,
        }),
      ),
    ).rejects.toMatchObject({ code: "CONFLICT" })
  })

  it("patches complaint, temperature and a diagnosis into version 2 with the old state in one revision", async () => {
    const patched = await asA(USER_OWNER, (scope) =>
      service.patch(scope, P1, visitId, {
        expectedVersion: 1,
        complaint: "شكوى تجريبية",
        vitals: { ...EMPTY_VITALS, tempC: "36.5" },
        diagnoses: [
          { icd10Code: ICD_CODE, text: "تشخيص تجريبي", isPrimary: true },
        ],
      }),
    )
    expect(patched).toMatchObject({
      version: 2,
      complaint: "شكوى تجريبية",
      vitals: { tempC: "36.5" },
    })
    expect(
      await count("SELECT id FROM visit_revisions WHERE visit_id = $1", [
        visitId,
      ]),
    ).toBe(1)
    const revision = await testDb.admin.query<{
      version: number
      complaint: string | null
    }>(
      "SELECT version, snapshot_json->>'complaint' AS complaint FROM visit_revisions WHERE visit_id = $1",
      [visitId],
    )
    expect(revision.rows[0]).toEqual({ version: 1, complaint: null })
    expect(
      await count(
        "SELECT id FROM audit_log WHERE entity = 'visit' AND entity_id = $1",
        [visitId],
      ),
    ).toBe(2)
  })

  it("conflicts on a stale expectedVersion and leaves an identical expectedVersion 2 as a no-op", async () => {
    await expect(
      asA(USER_OWNER, (scope) =>
        service.patch(scope, P1, visitId, {
          expectedVersion: 1,
          complaint: "شكوى تجريبية",
        }),
      ),
    ).rejects.toMatchObject({ code: "CONFLICT" })
    const same = await asA(USER_OWNER, (scope) =>
      service.patch(scope, P1, visitId, {
        expectedVersion: 2,
        complaint: "شكوى تجريبية",
      }),
    )
    expect(same.version).toBe(2)
    expect(await visitRow(visitId)).toMatchObject({ version: 2 })
    expect(
      await count(
        "SELECT id FROM audit_log WHERE entity = 'visit' AND entity_id = $1",
        [visitId],
      ),
    ).toBe(2)
    expect(
      await count("SELECT id FROM visit_revisions WHERE visit_id = $1", [
        visitId,
      ]),
    ).toBe(1)
  })

  it("replaces diagnoses with none in version 3 and keeps the diagnosis in the second revision", async () => {
    const patched = await asA(USER_OWNER, (scope) =>
      service.patch(scope, P1, visitId, { expectedVersion: 2, diagnoses: [] }),
    )
    expect(patched).toMatchObject({ version: 3, diagnoses: [] })
    const revision = await testDb.admin.query<{ n: string; temp: string }>(
      `SELECT jsonb_array_length(snapshot_json->'diagnoses')::text AS n,
              snapshot_json->'vitals'->>'tempC' AS temp
         FROM visit_revisions WHERE visit_id = $1 AND version = 2`,
      [visitId],
    )
    expect(revision.rows[0]).toEqual({ n: "1", temp: "36.5" })
  })

  it("rejects an unknown ICD code with 400 and leaves the visit unchanged", async () => {
    await expect(
      asA(USER_OWNER, (scope) =>
        service.patch(scope, P1, visitId, {
          expectedVersion: 3,
          diagnoses: [
            { icd10Code: "Q99.9", text: "غير موجود", isPrimary: false },
          ],
        }),
      ),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" })
    expect(await visitRow(visitId)).toMatchObject({ version: 3 })
  })

  it("rolls back the version, revision and audit when a child insert fails", async () => {
    const before = {
      version: (await visitRow(visitId))?.version,
      revisions: await count(
        "SELECT id FROM visit_revisions WHERE visit_id = $1",
        [visitId],
      ),
      audits: await count(
        "SELECT id FROM audit_log WHERE entity = 'visit' AND entity_id = $1",
        [visitId],
      ),
    }
    failIds = true
    try {
      await expect(
        asA(USER_OWNER, (scope) =>
          service.patch(scope, P1, visitId, {
            expectedVersion: 3,
            complaint: "شكوى ثانية",
            diagnoses: [
              { icd10Code: ICD_CODE, text: "تشخيص تجريبي", isPrimary: true },
            ],
          }),
        ),
      ).rejects.toThrow()
    } finally {
      failIds = false
    }
    expect(await visitRow(visitId)).toMatchObject({
      version: before.version,
      complaint: "شكوى تجريبية",
    })
    expect(
      await count("SELECT id FROM visit_revisions WHERE visit_id = $1", [
        visitId,
      ]),
    ).toBe(before.revisions)
    expect(
      await count(
        "SELECT id FROM audit_log WHERE entity = 'visit' AND entity_id = $1",
        [visitId],
      ),
    ).toBe(before.audits)
  })

  it("projects vitals only for nurses and refuses nurse and other-provider writes", async () => {
    const list = await asA(USER_NURSE, (scope) =>
      service.list(scope, P1, 1, 20),
    )
    expect(list.total).toBe(1)
    const row = list.data[0] ?? {}
    expect(row).toMatchObject({ view: "vitals", version: 3 })
    expect(Object.keys(row)).not.toContain("complaint")
    expect(Object.keys(row)).not.toContain("diagnoses")
    const single = await asA(USER_NURSE, (scope) =>
      service.get(scope, P1, visitId),
    )
    expect(Object.keys(single)).not.toContain("exam")
    await expect(
      asA(USER_NURSE, (scope) =>
        service.patch(scope, P1, visitId, {
          expectedVersion: 3,
          complaint: "x",
        }),
      ),
    ).rejects.toMatchObject({ code: "FORBIDDEN" })
    await expect(
      asA(USER_DOC2, (scope) =>
        service.patch(scope, P1, visitId, {
          expectedVersion: 3,
          complaint: "x",
        }),
      ),
    ).rejects.toMatchObject({ code: "FORBIDDEN" })
    await expect(
      asA(USER_DOC, (scope) =>
        service.create(scope, P2, { providerId: PROV_A2, appointmentId: null }),
      ),
    ).rejects.toMatchObject({ code: "FORBIDDEN" })
  })

  it("answers 404 for a wrong patient and keeps clinic B from reading clinic A's visit", async () => {
    await expect(
      asA(USER_OWNER, (scope) => service.get(scope, P2, visitId)),
    ).rejects.toMatchObject({ code: "NOT_FOUND" })
    await expect(
      withTenant(testDb.database, CLINIC_B, USER_OWNER_B, (scope) =>
        service.get(scope, P1, visitId),
      ),
    ).rejects.toMatchObject({ code: "NOT_FOUND" })
    expect(
      await withTenant(testDb.database, CLINIC_B, USER_OWNER_B, (scope) =>
        service.list(scope, P_B, 1, 20),
      ),
    ).toMatchObject({ total: 0, data: [] })
  })

  it.skipIf(!isPostgresMode)(
    "serializes two writers racing expectedVersion 1 across two connections (postgres CI only)",
    async () => {
      const created = await asA(USER_OWNER, (scope) =>
        service.create(scope, P2, {
          providerId: PROV_A,
          appointmentId: APPT_P2,
        }),
      )
      const raceId = created.id
      let gate = () => {}
      const barrier = new Promise<void>((resolve) => {
        gate = resolve
      })
      let arrived = 0
      const attempt = (complaint: string) =>
        asA(USER_OWNER, async (scope) => {
          arrived += 1
          if (arrived === 2) gate()
          await barrier
          return service.patch(scope, P2, raceId, {
            expectedVersion: 1,
            complaint,
          })
        })
      const results = await Promise.allSettled([attempt("أ"), attempt("ب")])
      const fulfilled = results.filter(
        (result) => result.status === "fulfilled",
      )
      const rejected = results.filter(
        (result): result is PromiseRejectedResult =>
          result.status === "rejected",
      )
      expect(fulfilled).toHaveLength(1)
      expect(rejected).toHaveLength(1)
      expect(rejected[0]?.reason).toMatchObject({ code: "CONFLICT" })
      expect(await visitRow(raceId)).toMatchObject({ version: 2 })
      expect(
        await count("SELECT id FROM visit_revisions WHERE visit_id = $1", [
          raceId,
        ]),
      ).toBe(1)
      expect(
        await count(
          "SELECT id FROM audit_log WHERE entity = 'visit' AND entity_id = $1",
          [raceId],
        ),
      ).toBe(2)
    },
  )
})
