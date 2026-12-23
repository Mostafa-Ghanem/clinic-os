import { eq } from "drizzle-orm"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { clinics } from "../src/schema/locations.ts"
import { patients } from "../src/schema/patients.ts"
import {
  createTestDatabase,
  getSqlState,
  type TestDatabase,
} from "./database.ts"
import {
  verifyAllTenantTables,
  verifyIsolationWithoutRls,
  verifyTenantIsolation,
} from "./isolation.ts"

const CLINIC_A = "018f0f0f-0000-7000-8000-000000000001"
const CLINIC_B = "018f0f0f-0000-7000-8000-000000000002"

const PATIENT_A = "018f0f0f-0000-7000-8000-000000005001"
const PATIENT_B = "018f0f0f-0000-7000-8000-000000005002"
const PATIENT_B2 = "018f0f0f-0000-7000-8000-000000005003"
const PATIENT_SHARED_PHONE = "018f0f0f-0000-7000-8000-000000005004"
const PATIENT_DUP_NID_A = "018f0f0f-0000-7000-8000-000000005005"
const PATIENT_NID_B = "018f0f0f-0000-7000-8000-000000005006"
const PATIENT_SOFT_1 = "018f0f0f-0000-7000-8000-000000005007"
const PATIENT_SOFT_2 = "018f0f0f-0000-7000-8000-000000005008"
const PATIENT_INVALID = "018f0f0f-0000-7000-8000-000000005009"

const SHARED_PHONE = "+201000000000"
const NID_A = "00000000000001"
const NID_SOFT = "00000000000002"
const SOFT_DELETED_AT = "2026-12-23T12:00:00.000Z"

describe("patients schema, constraints, and tenant isolation matrix", () => {
  let testDb: TestDatabase

  beforeAll(async () => {
    testDb = await createTestDatabase()

    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_A)

      await tx.orm.insert(clinics).values({
        id: CLINIC_A,
        name: "عيادة تجريبية أ",
        slug: "demo-a",
      })
      await tx.orm.insert(patients).values({
        id: PATIENT_A,
        clinicId: CLINIC_A,
        fullName: "مريض تجريبي أ",
        fullNameNormalized: "مريض تجريبي ا",
        sex: "unknown",
        birthDate: "2010-01-01",
        phoneE164: SHARED_PHONE,
        nationalId: NID_A,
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
      await tx.orm.insert(patients).values({
        id: PATIENT_B,
        clinicId: CLINIC_B,
        fullName: "مريض تجريبي ب",
        fullNameNormalized: "مريض تجريبي ب",
        sex: "female",
      })
    })
  })

  afterAll(async () => {
    await testDb?.close()
  })

  it("audits all tenant tables via verifyAllTenantTables", async () => {
    await verifyAllTenantTables(testDb)
  })

  it("fails verifyAllTenantTables when a disposable table with clinic_id lacks RLS/policy", async () => {
    await testDb.admin.query(
      "CREATE TABLE public._unprotected_tenant_probe (id uuid PRIMARY KEY, clinic_id uuid NOT NULL)",
    )
    try {
      await expect(verifyAllTenantTables(testDb)).rejects.toThrow(
        /_unprotected_tenant_probe/,
      )
    } finally {
      await testDb.admin.query(
        "DROP TABLE IF EXISTS public._unprotected_tenant_probe",
      )
    }
  })

  it("passes the full M1 tenant isolation matrix on patients", async () => {
    await verifyTenantIsolation(testDb, {
      table: "patients",
      clinicA: CLINIC_A,
      clinicB: CLINIC_B,
      rowIdA: PATIENT_A,
      rowIdB: PATIENT_B,
      updateColumn: "full_name",
      foreignInsert: {
        id: PATIENT_B2,
        clinic_id: CLINIC_B,
        full_name: "مريض خارج النطاق",
        full_name_normalized: "مريض خارج النطاق",
        sex: "unknown",
      },
    })
  })

  it("exposes both clinic A and B patients in verifyIsolationWithoutRls negative control", async () => {
    await verifyIsolationWithoutRls(testDb, "patients", [PATIENT_A, PATIENT_B])
  })

  it("defaults allergy_status to unknown and allows two clinic A patients to share phone_e164", async () => {
    try {
      await testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)

        const first = await tx.orm
          .select()
          .from(patients)
          .where(eq(patients.id, PATIENT_A))
        expect(first[0]?.allergyStatus).toBe("unknown")

        const second = await tx.orm
          .insert(patients)
          .values({
            id: PATIENT_SHARED_PHONE,
            clinicId: CLINIC_A,
            fullName: "مريض مشترك الهاتف",
            fullNameNormalized: "مريض مشترك الهاتف",
            sex: "male",
            phoneE164: SHARED_PHONE,
          })
          .returning()

        expect(second[0]?.phoneE164).toBe(SHARED_PHONE)
      })
    } finally {
      await testDb.admin.query("DELETE FROM public.patients WHERE id = $1", [
        PATIENT_SHARED_PHONE,
      ])
    }
  })

  it("rejects duplicate active national_id in clinic A (23505) while permitting same ID in clinic B and reuse after soft-delete", async () => {
    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(patients).values({
          id: PATIENT_DUP_NID_A,
          clinicId: CLINIC_A,
          fullName: "مريض مكرر",
          fullNameNormalized: "مريض مكرر",
          sex: "unknown",
          nationalId: NID_A,
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23505")

    try {
      await testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_B)
        await tx.orm.insert(patients).values({
          id: PATIENT_NID_B,
          clinicId: CLINIC_B,
          fullName: "مريض ب بنفس الرقم",
          fullNameNormalized: "مريض ب بنفس الرقم",
          sex: "unknown",
          nationalId: NID_A,
        })
      })

      await testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(patients).values({
          id: PATIENT_SOFT_1,
          clinicId: CLINIC_A,
          fullName: "مريض محذوف",
          fullNameNormalized: "مريض محذوف",
          sex: "unknown",
          nationalId: NID_SOFT,
        })
        await tx.orm
          .update(patients)
          .set({ deletedAt: SOFT_DELETED_AT, updatedAt: SOFT_DELETED_AT })
          .where(eq(patients.id, PATIENT_SOFT_1))
        await tx.orm.insert(patients).values({
          id: PATIENT_SOFT_2,
          clinicId: CLINIC_A,
          fullName: "مريض معاد إنشاؤه",
          fullNameNormalized: "مريض معاد انشاؤه",
          sex: "unknown",
          nationalId: NID_SOFT,
        })
      })
    } finally {
      await testDb.admin.query(
        "DELETE FROM public.patients WHERE id = ANY($1::uuid[])",
        [[PATIENT_NID_B, PATIENT_SOFT_1, PATIENT_SOFT_2]],
      )
    }
  })

  it("rejects blank normalized name, empty/spaced full name, non-ASCII or 13-digit national ID, invalid sex, and allergy_status none with 23514", async () => {
    const invalidCases: Array<Record<string, unknown>> = [
      {
        fullName: "مريض تجريبي",
        fullNameNormalized: "   ",
        sex: "unknown",
      },
      {
        fullName: "   ",
        fullNameNormalized: "مريض",
        sex: "unknown",
      },
      {
        fullName: "مريض أرقام عربية",
        fullNameNormalized: "مريض ارقام عربية",
        sex: "unknown",
        nationalId: "٠٠٠٠٠٠٠٠٠٠٠٠٠١",
      },
      {
        fullName: "مريض 13 رقم",
        fullNameNormalized: "مريض 13 رقم",
        sex: "unknown",
        nationalId: "0000000000001",
      },
      {
        fullName: "مريض نوع غير صالح",
        fullNameNormalized: "مريض نوع غير صالح",
        sex: "other",
      },
      {
        fullName: "مريض حساسية غير صالحة",
        fullNameNormalized: "مريض حساسية غير صالحة",
        sex: "unknown",
        allergyStatus: "none",
      },
    ]

    for (const badCase of invalidCases) {
      await expect(
        testDb.database.transaction(async (tx) => {
          await tx.setRole("clinic_app")
          await tx.setLocal("app.clinic_id", CLINIC_A)
          await tx.query(
            `INSERT INTO public.patients
               (id, clinic_id, full_name, full_name_normalized, sex, national_id, allergy_status)
             VALUES ($1, $2, $3, $4, $5, $6, $7)`,
            [
              PATIENT_INVALID,
              CLINIC_A,
              badCase.fullName,
              badCase.fullNameNormalized,
              badCase.sex,
              badCase.nationalId ?? null,
              badCase.allergyStatus ?? "unknown",
            ],
          )
        }),
      ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23514")
    }
  })
})
