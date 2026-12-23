import { clinics } from "@clinic-os/db/schema/locations"
import { memberships, users } from "@clinic-os/db/schema/staff"
import { createTestDatabase, type TestDatabase } from "@clinic-os/db/test"
import type { Id } from "@clinic-os/shared/base"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { type TenantContext, withTenant } from "../../lib/tenancy.ts"
import {
  findDuplicates,
  findPatient,
  insertAudit,
  insertPatient,
  listPatients,
  lockPatient,
  updatePatient,
} from "./repo.ts"
import { createPatientsService, type PatientsRepo } from "./service.ts"

function id(n: number): Id {
  return `018f0f0f-0000-7000-8000-${n.toString(16).padStart(12, "0")}`
}

const CLINIC_A = id(0xf001)
const CLINIC_B = id(0xf002)
const OWNER_A = id(0xf101)
const OWNER_B = id(0xf102)
const SECRETARY_A = id(0xf103)
const ISO_T0 = "2026-01-01T10:00:00.000Z"

const email = (local: string) =>
  `${local}${String.fromCharCode(64)}example.test`

let testDb: TestDatabase
let now = new Date(ISO_T0)
let nextId = 0x5000

function freshId(): Id {
  nextId += 1
  return id(nextId)
}

function service(repo?: Partial<PatientsRepo>, clock?: () => Date) {
  return createPatientsService({
    clock: clock ?? (() => now),
    newId: freshId,
    repo: repo === undefined ? undefined : { ...DEFAULT_REPO, ...repo },
  })
}

const DEFAULT_REPO: PatientsRepo = {
  findPatient,
  lockPatient,
  listPatients,
  findDuplicates,
  insertPatient,
  updatePatient,
  insertAudit,
}

function run<Result>(
  clinicId: Id,
  userId: Id,
  work: (scope: TenantContext) => Promise<Result>,
): Promise<Result> {
  return withTenant(testDb.database, clinicId, userId, work)
}

async function sum(sql: string, params: unknown[]): Promise<number> {
  const result = await testDb.admin.query<{ n: string }>(sql, params)
  return Number(result.rows[0]?.n ?? 0)
}

const FIRST = {
  fullName: "مَرِيض تجريبي أ",
  sex: "female" as const,
  birthDate: "2010-01-01",
  phoneE164: "+201000000000",
  nationalId: "00000000000001",
  address: null,
  bloodGroup: null,
  emergencyContact: null,
}
const SECOND = {
  fullName: "مريض تجريبي ب",
  sex: "male" as const,
  birthDate: null,
  phoneE164: "+201000000000",
  nationalId: null,
  address: null,
  bloodGroup: null,
  emergencyContact: null,
}

describe("patient service", () => {
  beforeAll(async () => {
    testDb = await createTestDatabase()
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      await tx.orm.insert(users).values([
        { id: OWNER_A, name: "مالك أ", email: email("pat-owner-a") },
        { id: SECRETARY_A, name: "سكرتيرة أ", email: email("pat-sec-a") },
        { id: OWNER_B, name: "مالك ب", email: email("pat-owner-b") },
      ])
    })
    for (const [clinicId, name, slug, userId, membership] of [
      [CLINIC_A, "عيادة أ", "pat-a", OWNER_A, id(0xf201)],
      [CLINIC_B, "عيادة ب", "pat-b", OWNER_B, id(0xf202)],
    ] as const) {
      await testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", clinicId)
        await tx.orm.insert(clinics).values({ id: clinicId, name, slug })
        await tx.orm
          .insert(memberships)
          .values({ id: membership, clinicId, userId, role: "owner" })
      })
    }
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_A)
      await tx.orm.insert(memberships).values({
        id: id(0xf203),
        clinicId: CLINIC_A,
        userId: SECRETARY_A,
        role: "secretary",
      })
    })
  })

  afterAll(async () => {
    await testDb.close()
  })

  it("searches by name prefix, exact mobile and national ID, and escapes wildcards", async () => {
    now = new Date(ISO_T0)
    const svc = service()
    const first = await run(CLINIC_A, OWNER_A, (scope) =>
      svc.create(scope, FIRST),
    )
    await run(CLINIC_A, OWNER_A, (scope) => svc.create(scope, SECOND))
    const search = (q: string) =>
      run(CLINIC_A, OWNER_A, (scope) =>
        svc.list(scope, { q, page: 1, pageSize: 20 }),
      )

    expect((await search("مريض ت")).total).toBe(2)
    expect((await search("%")).total).toBe(0)
    expect((await search("_")).total).toBe(0)
    expect((await search("+201000000000")).total).toBe(2)
    expect((await search("01000000000")).total).toBe(2)
    expect((await search("٠١٠٠٠٠٠٠٠٠٠")).total).toBe(2)
    expect((await search("+20100000000")).total).toBe(0)
    const byId = await search("00000000000001")
    expect(byId.total).toBe(1)
    expect(byId.data.map((row) => row.id)).toEqual([first.id])
  })

  it("orders by created_at then id, and keeps total on empty pages", async () => {
    const svc = service()
    const all = await run(CLINIC_A, OWNER_A, (scope) =>
      svc.list(scope, { page: 1, pageSize: 20 }),
    )
    expect(all.total).toBe(2)
    expect(all.data[0]?.fullName).toBe(SECOND.fullName)
    const empty = await run(CLINIC_A, OWNER_A, (scope) =>
      svc.list(scope, { page: 2, pageSize: 2 }),
    )
    expect(empty).toMatchObject({ data: [], total: 2, page: 2, pageSize: 2 })
    const ids = await run(CLINIC_A, OWNER_A, (scope) =>
      svc.list(scope, { page: 1, pageSize: 20 }),
    )
    expect(Object.keys(ids.data[0] ?? {}).sort()).toEqual(
      [
        "address",
        "bloodGroup",
        "birthDate",
        "createdAt",
        "emergencyContact",
        "fullName",
        "id",
        "nationalId",
        "phoneE164",
        "sex",
        "updatedAt",
      ].sort(),
    )
  })

  it("reports duplicates with ordered reasons and honours excludeId", async () => {
    const svc = service()
    const list = await run(CLINIC_A, OWNER_A, (scope) =>
      svc.list(scope, { page: 1, pageSize: 20 }),
    )
    const secondId = list.data[0]?.id ?? ""
    const firstId = list.data[1]?.id ?? ""
    const matches = await run(CLINIC_A, OWNER_A, (scope) =>
      svc.duplicates(scope, { ...FIRST, excludeId: undefined }),
    )
    expect(matches).toEqual([
      {
        id: secondId,
        fullName: SECOND.fullName,
        matchedOn: ["phoneE164"],
      },
      {
        id: firstId,
        fullName: FIRST.fullName,
        matchedOn: ["nationalId", "phoneE164", "fullNameAndBirthDate"],
      },
    ])
    const excluded = await run(CLINIC_A, OWNER_A, (scope) =>
      svc.duplicates(scope, { ...FIRST, excludeId: firstId }),
    )
    expect(excluded.map((row) => row.id)).toEqual([secondId])
    // A null birth date never contributes a name match.
    const nameOnly = await run(CLINIC_A, OWNER_A, (scope) =>
      svc.duplicates(scope, {
        fullName: SECOND.fullName,
        birthDate: null,
        phoneE164: null,
        nationalId: null,
      }),
    )
    expect(nameOnly).toEqual([])
    // Duplicate lookup is advisory and writes no audit.
    const audits = await sum(
      "SELECT count(*)::text AS n FROM audit_log WHERE clinic_id = $1 AND entity = 'patient'",
      [CLINIC_A],
    )
    await run(CLINIC_A, OWNER_A, (scope) =>
      svc.duplicates(scope, { ...FIRST, excludeId: undefined }),
    )
    expect(
      await sum(
        "SELECT count(*)::text AS n FROM audit_log WHERE clinic_id = $1 AND entity = 'patient'",
        [CLINIC_A],
      ),
    ).toBe(audits)
  })

  it("accepts Cairo today as a birth date and rejects tomorrow", async () => {
    const svc = service(undefined, () => new Date("2026-01-01T22:00:00.000Z"))
    const accepted = await run(CLINIC_A, OWNER_A, (scope) =>
      svc.create(scope, {
        ...SECOND,
        birthDate: "2026-01-02",
        nationalId: null,
      }),
    )
    expect(accepted.birthDate).toBe("2026-01-02")
    await expect(
      run(CLINIC_A, OWNER_A, (scope) =>
        svc.create(scope, { ...SECOND, birthDate: "2026-01-03" }),
      ),
    ).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      details: [{ path: "body.birthDate", code: "future" }],
    })
  })

  it("audits real updates once, keeps no-op patches silent, and rolls back on audit failure", async () => {
    now = new Date(ISO_T0)
    const svc = service()
    const created = await run(CLINIC_A, OWNER_A, (scope) =>
      svc.create(scope, { ...FIRST, nationalId: null, phoneE164: null }),
    )
    now = new Date("2026-01-01T11:00:00.000Z")
    const patched = await run(CLINIC_A, OWNER_A, (scope) =>
      svc.patch(scope, created.id, { address: "شارع تجريبي 1" }),
    )
    expect(patched.address).toBe("شارع تجريبي 1")
    expect(patched.updatedAt).toBe("2026-01-01T11:00:00.000Z")
    const auditCount = () =>
      sum(
        "SELECT count(*)::text AS n FROM audit_log WHERE entity_id = $1 AND action = 'update'",
        [created.id],
      )
    expect(await auditCount()).toBe(1)
    const diff = await testDb.admin.query<{ diff_json: { fields: string[] } }>(
      "SELECT diff_json FROM audit_log WHERE entity_id = $1 AND action = 'update'",
      [created.id],
    )
    expect(diff.rows[0]?.diff_json).toEqual({ fields: ["address"] })

    now = new Date("2026-01-01T12:00:00.000Z")
    const again = await run(CLINIC_A, OWNER_A, (scope) =>
      svc.patch(scope, created.id, { address: "شارع تجريبي 1" }),
    )
    expect(again.updatedAt).toBe("2026-01-01T11:00:00.000Z")
    expect(await auditCount()).toBe(1)

    const failing = service({
      insertAudit: async () => {
        throw new Error("synthetic audit failure")
      },
    })
    await expect(
      run(CLINIC_A, OWNER_A, (scope) =>
        failing.patch(scope, created.id, { address: "عنوان آخر" }),
      ),
    ).rejects.toThrow("synthetic audit failure")
    const untouched = await run(CLINIC_A, OWNER_A, (scope) =>
      svc.get(scope, created.id),
    )
    expect(untouched.address).toBe("شارع تجريبي 1")
    expect(await auditCount()).toBe(1)
  })

  it("reuses a national ID only across clinics and never inside one", async () => {
    const svc = service()
    const id1 = "00000000000099"
    await run(CLINIC_A, OWNER_A, (scope) =>
      svc.create(scope, { ...SECOND, nationalId: id1 }),
    )
    await expect(
      run(CLINIC_A, OWNER_A, (scope) =>
        svc.create(scope, { ...SECOND, nationalId: id1 }),
      ),
    ).rejects.toMatchObject({ code: "CONFLICT" })
    const inB = await run(CLINIC_B, OWNER_B, (scope) =>
      svc.create(scope, { ...SECOND, nationalId: id1 }),
    )
    expect(inB.nationalId).toBe(id1)
  })

  it("keeps clinic B out of clinic A patient records", async () => {
    const svc = service()
    const list = await run(CLINIC_A, OWNER_A, (scope) =>
      svc.list(scope, { page: 1, pageSize: 20 }),
    )
    const aPatient = list.data[0]?.id ?? ""
    await expect(
      run(CLINIC_B, OWNER_B, (scope) => svc.get(scope, aPatient)),
    ).rejects.toMatchObject({ code: "NOT_FOUND" })
    await expect(
      run(CLINIC_B, OWNER_B, (scope) =>
        svc.patch(scope, aPatient, { address: "عنوان" }),
      ),
    ).rejects.toMatchObject({ code: "NOT_FOUND" })
    const bList = await run(CLINIC_B, OWNER_B, (scope) =>
      svc.list(scope, { q: "مريض", page: 1, pageSize: 20 }),
    )
    expect(bList.data.map((row) => row.id)).not.toContain(aPatient)
  })

  it("ignores soft-deleted rows and other clinics in search and duplicates", async () => {
    const svc = service()
    const gone = await run(CLINIC_A, OWNER_A, (scope) =>
      svc.create(scope, {
        ...SECOND,
        phoneE164: "+201155555555",
        nationalId: null,
      }),
    )
    await run(CLINIC_B, OWNER_B, (scope) =>
      svc.create(scope, {
        ...SECOND,
        phoneE164: "+201266666666",
        nationalId: null,
      }),
    )
    await testDb.admin.query(
      "UPDATE patients SET deleted_at = now() WHERE id = $1",
      [gone.id],
    )
    const phoneOnly = (phoneE164: string) => ({
      fullName: "شخص آخر",
      birthDate: null,
      phoneE164,
      nationalId: null,
    })
    expect(
      await run(CLINIC_A, OWNER_A, (scope) =>
        svc.duplicates(scope, phoneOnly("+201155555555")),
      ),
    ).toEqual([])
    expect(
      await run(CLINIC_A, OWNER_A, (scope) =>
        svc.duplicates(scope, phoneOnly("+201266666666")),
      ),
    ).toEqual([])
    const found = await run(CLINIC_A, OWNER_A, (scope) =>
      svc.list(scope, { q: "+201155555555", page: 1, pageSize: 20 }),
    )
    expect(found.total).toBe(0)
    await expect(
      run(CLINIC_A, OWNER_A, (scope) => svc.get(scope, gone.id)),
    ).rejects.toMatchObject({ code: "NOT_FOUND" })
  })

  it("maps Arabic-Indic and Eastern Arabic-Indic digits to ASCII in stored lookup, search, and duplicates", async () => {
    const svc = service()
    const savedNames = ["مريض 2", "مريض ٢", "مريض ۲"] as const
    for (const fullName of savedNames) {
      const created = await run(CLINIC_A, OWNER_A, (scope) =>
        svc.create(scope, {
          ...SECOND,
          fullName,
          birthDate: "1995-03-04",
          phoneE164: null,
          nationalId: null,
        }),
      )
      expect(created.fullName).toBe(fullName)
    }

    for (const q of savedNames) {
      const res = await run(CLINIC_A, OWNER_A, (scope) =>
        svc.list(scope, { q, page: 1, pageSize: 20 }),
      )
      expect(res.data.map((p) => p.fullName).sort()).toEqual(
        [...savedNames].sort(),
      )
    }

    const dupes = await run(CLINIC_A, OWNER_A, (scope) =>
      svc.duplicates(scope, {
        fullName: "مريض ٢",
        birthDate: "1995-03-04",
        phoneE164: null,
        nationalId: null,
      }),
    )
    expect(dupes.map((d) => d.fullName).sort()).toEqual([...savedNames].sort())
    expect(
      dupes.every((d) => d.matchedOn.includes("fullNameAndBirthDate")),
    ).toBe(true)
  })
})
