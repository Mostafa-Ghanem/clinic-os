import { eq } from "drizzle-orm"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { clinics } from "../src/schema/locations.ts"
import {
  allergies,
  attachments,
  type ConsentItem,
  conditions,
  consents,
  icd10Codes,
} from "../src/schema/patient-records.ts"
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

const PATIENT_A1 = "018f0f0f-0000-7000-8000-000000008001"
const PATIENT_A2 = "018f0f0f-0000-7000-8000-000000008002"
const PATIENT_B = "018f0f0f-0000-7000-8000-000000008003"

const ALLERGY_A = "018f0f0f-0000-7000-8000-000000008101"
const ALLERGY_B = "018f0f0f-0000-7000-8000-000000008102"
const ALLERGY_B2 = "018f0f0f-0000-7000-8000-000000008103"
const ALLERGY_BAD = "018f0f0f-0000-7000-8000-000000008104"

const CONDITION_A = "018f0f0f-0000-7000-8000-000000008201"
const CONDITION_B = "018f0f0f-0000-7000-8000-000000008202"
const CONDITION_B2 = "018f0f0f-0000-7000-8000-000000008203"
const CONDITION_BAD = "018f0f0f-0000-7000-8000-000000008204"

const ATTACHMENT_A1 = "018f0f0f-0000-7000-8000-000000008301"
const ATTACHMENT_A2 = "018f0f0f-0000-7000-8000-000000008302"
const ATTACHMENT_B = "018f0f0f-0000-7000-8000-000000008303"
const ATTACHMENT_B2 = "018f0f0f-0000-7000-8000-000000008304"
const ATTACHMENT_TEMP_1 = "018f0f0f-0000-7000-8000-000000008305"
const ATTACHMENT_TEMP_2 = "018f0f0f-0000-7000-8000-000000008306"
const ATTACHMENT_TEMP_B = "018f0f0f-0000-7000-8000-000000008307"

const CONSENT_A = "018f0f0f-0000-7000-8000-000000008401"
const CONSENT_B = "018f0f0f-0000-7000-8000-000000008402"
const CONSENT_B2 = "018f0f0f-0000-7000-8000-000000008403"
const CONSENT_TEMP = "018f0f0f-0000-7000-8000-000000008404"

const VALID_ITEMS: ConsentItem[] = [
  { key: "care", accepted: true },
  { key: "records", accepted: true },
  { key: "contact", accepted: true },
  { key: "attachments", accepted: true },
  { key: "acknowledgment", accepted: true },
]

const SIGNED_AT = "2026-12-23T10:00:00.000Z"

describe("ICD-10 catalog and patient clinical metadata schema and isolation", () => {
  let testDb: TestDatabase

  beforeAll(async () => {
    testDb = await createTestDatabase()

    await testDb.admin.query(
      "INSERT INTO public.icd10_codes (code, label_en, label_ar, search_text) VALUES ($1, $2, $3, $4)",
      ["Z99.0000", "Synthetic Test Code", "رمز تجريبي", "z99.0000 synthetic"],
    )

    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_A)

      await tx.orm.insert(clinics).values({
        id: CLINIC_A,
        name: "عيادة تجريبية أ",
        slug: "demo-a",
      })
      await tx.orm.insert(patients).values([
        {
          id: PATIENT_A1,
          clinicId: CLINIC_A,
          fullName: "مريض أ١",
          fullNameNormalized: "مريض ا1",
          sex: "unknown",
        },
        {
          id: PATIENT_A2,
          clinicId: CLINIC_A,
          fullName: "مريض أ٢",
          fullNameNormalized: "مريض ا2",
          sex: "female",
        },
      ])
      await tx.orm.insert(allergies).values({
        id: ALLERGY_A,
        clinicId: CLINIC_A,
        patientId: PATIENT_A1,
        substanceText: "Synthetic Substance A",
        severity: "mild",
      })
      await tx.orm.insert(conditions).values({
        id: CONDITION_A,
        clinicId: CLINIC_A,
        patientId: PATIENT_A1,
        icd10Code: "Z99.0000",
        text: "Synthetic Condition A",
        status: "active",
      })
      await tx.orm.insert(attachments).values([
        {
          id: ATTACHMENT_A1,
          clinicId: CLINIC_A,
          patientId: PATIENT_A1,
          kind: "consent",
          storageKey: "clinic-a/shared-key.pdf",
          mime: "application/pdf",
          size: 1024,
        },
        {
          id: ATTACHMENT_A2,
          clinicId: CLINIC_A,
          patientId: PATIENT_A2,
          kind: "consent",
          storageKey: "clinic-a/other-patient.pdf",
          mime: "application/pdf",
          size: 1024,
        },
      ])
      await tx.orm.insert(consents).values({
        id: CONSENT_A,
        clinicId: CLINIC_A,
        patientId: PATIENT_A1,
        version: 1,
        itemsJson: VALID_ITEMS,
        signedBy: "مريض أ١",
        signedAt: SIGNED_AT,
        fileId: ATTACHMENT_A1,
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
        fullName: "مريض ب",
        fullNameNormalized: "مريض ب",
        sex: "male",
      })
      await tx.orm.insert(allergies).values({
        id: ALLERGY_B,
        clinicId: CLINIC_B,
        patientId: PATIENT_B,
        substanceText: "Synthetic Substance B",
        severity: "moderate",
      })
      await tx.orm.insert(conditions).values({
        id: CONDITION_B,
        clinicId: CLINIC_B,
        patientId: PATIENT_B,
        icd10Code: "Z99.0000",
        text: "Synthetic Condition B",
        status: "resolved",
      })
      await tx.orm.insert(attachments).values({
        id: ATTACHMENT_B,
        clinicId: CLINIC_B,
        patientId: PATIENT_B,
        kind: "consent",
        storageKey: "clinic-b/consent.pdf",
        mime: "application/pdf",
        size: 1024,
      })
      await tx.orm.insert(consents).values({
        id: CONSENT_B,
        clinicId: CLINIC_B,
        patientId: PATIENT_B,
        version: 1,
        itemsJson: VALID_ITEMS,
        signedBy: "مريض ب",
        signedAt: SIGNED_AT,
        fileId: ATTACHMENT_B,
      })
    })
  })

  afterAll(async () => {
    await testDb?.close()
  })

  it("audits all tenant tables including allergies, conditions, attachments, and consents", async () => {
    await verifyAllTenantTables(testDb)
  })

  it("passes the M1 tenant isolation matrix on allergies, conditions, and consents", async () => {
    await verifyTenantIsolation(testDb, {
      table: "allergies",
      clinicA: CLINIC_A,
      clinicB: CLINIC_B,
      rowIdA: ALLERGY_A,
      rowIdB: ALLERGY_B,
      updateColumn: "substance_text",
      foreignInsert: {
        id: ALLERGY_B2,
        clinic_id: CLINIC_B,
        patient_id: PATIENT_B,
        substance_text: "Foreign Allergy",
        severity: "unknown",
      },
    })

    await verifyTenantIsolation(testDb, {
      table: "conditions",
      clinicA: CLINIC_A,
      clinicB: CLINIC_B,
      rowIdA: CONDITION_A,
      rowIdB: CONDITION_B,
      updateColumn: "text",
      foreignInsert: {
        id: CONDITION_B2,
        clinic_id: CLINIC_B,
        patient_id: PATIENT_B,
        text: "Foreign Condition",
        status: "active",
      },
    })

    await verifyTenantIsolation(testDb, {
      table: "consents",
      clinicA: CLINIC_A,
      clinicB: CLINIC_B,
      rowIdA: CONSENT_A,
      rowIdB: CONSENT_B,
      updateColumn: "signed_by",
      foreignInsert: {
        id: CONSENT_B2,
        clinic_id: CLINIC_B,
        patient_id: PATIENT_B,
        version: 1,
        items_json: JSON.stringify(VALID_ITEMS),
        signed_by: "مريض ب",
        signed_at: SIGNED_AT,
      },
    })
  })

  it("passes the M1 tenant isolation matrix on attachments (isolated fixture without extra A rows)", async () => {
    await testDb.admin.query("DELETE FROM public.attachments WHERE id = $1", [
      ATTACHMENT_A2,
    ])
    try {
      await verifyTenantIsolation(testDb, {
        table: "attachments",
        clinicA: CLINIC_A,
        clinicB: CLINIC_B,
        rowIdA: ATTACHMENT_A1,
        rowIdB: ATTACHMENT_B,
        updateColumn: "mime",
        foreignInsert: {
          id: ATTACHMENT_B2,
          clinic_id: CLINIC_B,
          patient_id: PATIENT_B,
          kind: "other",
          storage_key: "clinic-b/foreign-attachment.pdf",
          mime: "application/pdf",
          size: 512,
        },
      })
    } finally {
      await testDb.admin.query(
        `INSERT INTO public.attachments
           (id, clinic_id, patient_id, kind, storage_key, mime, size)
         VALUES ($1, $2, $3, 'consent', 'clinic-a/other-patient.pdf', 'application/pdf', 1024)`,
        [ATTACHMENT_A2, CLINIC_A, PATIENT_A2],
      )
    }
  })

  it("exposes cross-tenant consents in disposable negative control without RLS", async () => {
    await verifyIsolationWithoutRls(testDb, "consents", [CONSENT_A, CONSENT_B])
  })

  it("rejects clinic A clinical children targeting clinic B patient with 23503 on every patient FK", async () => {
    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(allergies).values({
          id: ALLERGY_BAD,
          clinicId: CLINIC_A,
          patientId: PATIENT_B,
          substanceText: "Cross Patient Allergy",
          severity: "mild",
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23503")

    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(conditions).values({
          id: CONDITION_BAD,
          clinicId: CLINIC_A,
          patientId: PATIENT_B,
          text: "Cross Patient Condition",
          status: "active",
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23503")

    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(attachments).values({
          id: ATTACHMENT_TEMP_1,
          clinicId: CLINIC_A,
          patientId: PATIENT_B,
          kind: "other",
          storageKey: "clinic-a/cross-patient.pdf",
          mime: "application/pdf",
          size: 128,
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23503")

    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(consents).values({
          id: CONSENT_TEMP,
          clinicId: CLINIC_A,
          patientId: PATIENT_B,
          version: 1,
          itemsJson: VALID_ITEMS,
          signedBy: "Cross",
          signedAt: SIGNED_AT,
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23503")
  })

  it("rejects consent file in B or belonging to another clinic A patient with 23503 while allowing same patient attachment", async () => {
    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(consents).values({
          id: CONSENT_TEMP,
          clinicId: CLINIC_A,
          patientId: PATIENT_A1,
          version: 1,
          itemsJson: VALID_ITEMS,
          signedBy: "مريض أ١",
          signedAt: SIGNED_AT,
          fileId: ATTACHMENT_B,
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23503")

    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(consents).values({
          id: CONSENT_TEMP,
          clinicId: CLINIC_A,
          patientId: PATIENT_A1,
          version: 1,
          itemsJson: VALID_ITEMS,
          signedBy: "مريض أ١",
          signedAt: SIGNED_AT,
          fileId: ATTACHMENT_A2,
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23503")

    try {
      await testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        const inserted = await tx.orm
          .insert(consents)
          .values({
            id: CONSENT_TEMP,
            clinicId: CLINIC_A,
            patientId: PATIENT_A1,
            version: 1,
            itemsJson: VALID_ITEMS,
            signedBy: "مريض أ١",
            signedAt: SIGNED_AT,
            fileId: ATTACHMENT_A1,
          })
          .returning()
        expect(inserted[0]?.fileId).toBe(ATTACHMENT_A1)
      })
    } finally {
      await testDb.admin.query("DELETE FROM public.consents WHERE id = $1", [
        CONSENT_TEMP,
      ])
    }
  })

  it("rejects consent version 0 and items_json length 4 with 23514", async () => {
    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(consents).values({
          id: CONSENT_TEMP,
          clinicId: CLINIC_A,
          patientId: PATIENT_A1,
          version: 0,
          itemsJson: VALID_ITEMS,
          signedBy: "مريض أ١",
          signedAt: SIGNED_AT,
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23514")

    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(consents).values({
          id: CONSENT_TEMP,
          clinicId: CLINIC_A,
          patientId: PATIENT_A1,
          version: 1,
          itemsJson: VALID_ITEMS.slice(0, 4),
          signedBy: "مريض أ١",
          signedAt: SIGNED_AT,
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23514")
  })

  it("enforces attachment size bounds 1..20971520 (23514) and per-clinic unique storage_key (23505)", async () => {
    for (const invalidSize of [0, 20971521]) {
      await expect(
        testDb.database.transaction(async (tx) => {
          await tx.setRole("clinic_app")
          await tx.setLocal("app.clinic_id", CLINIC_A)
          await tx.orm.insert(attachments).values({
            id: ATTACHMENT_TEMP_1,
            clinicId: CLINIC_A,
            patientId: PATIENT_A1,
            kind: "image",
            storageKey: "clinic-a/bad-size.png",
            mime: "image/png",
            size: invalidSize,
          })
        }),
      ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23514")
    }

    try {
      await testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(attachments).values([
          {
            id: ATTACHMENT_TEMP_1,
            clinicId: CLINIC_A,
            patientId: PATIENT_A1,
            kind: "image",
            storageKey: "shared/exact-min.png",
            mime: "image/png",
            size: 1,
          },
          {
            id: ATTACHMENT_TEMP_2,
            clinicId: CLINIC_A,
            patientId: PATIENT_A1,
            kind: "radiology",
            storageKey: "clinic-a/exact-max.pdf",
            mime: "application/pdf",
            size: 20971520,
          },
        ])
      })

      await expect(
        testDb.database.transaction(async (tx) => {
          await tx.setRole("clinic_app")
          await tx.setLocal("app.clinic_id", CLINIC_A)
          await tx.orm.insert(attachments).values({
            id: ATTACHMENT_TEMP_B,
            clinicId: CLINIC_A,
            patientId: PATIENT_A1,
            kind: "image",
            storageKey: "shared/exact-min.png",
            mime: "image/png",
            size: 100,
          })
        }),
      ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23505")

      await testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_B)
        await tx.orm.insert(attachments).values({
          id: ATTACHMENT_TEMP_B,
          clinicId: CLINIC_B,
          patientId: PATIENT_B,
          kind: "image",
          storageKey: "shared/exact-min.png",
          mime: "image/png",
          size: 100,
        })
      })
    } finally {
      await testDb.admin.query(
        "DELETE FROM public.attachments WHERE id = ANY($1::uuid[])",
        [[ATTACHMENT_TEMP_1, ATTACHMENT_TEMP_2, ATTACHMENT_TEMP_B]],
      )
    }
  })

  it("rejects blank allergy substance_text and blank condition text with 23514", async () => {
    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(allergies).values({
          id: ALLERGY_BAD,
          clinicId: CLINIC_A,
          patientId: PATIENT_A1,
          substanceText: "   ",
          severity: "unknown",
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23514")

    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(conditions).values({
          id: CONDITION_BAD,
          clinicId: CLINIC_A,
          patientId: PATIENT_A1,
          text: "   ",
          status: "active",
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23514")
  })

  it("enforces global icd10_codes catalog permissions, code format, and condition FK", async () => {
    // clinic_app reads synthetic Z99.0000 with no tenant context
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      const rows = await tx.orm
        .select()
        .from(icd10Codes)
        .where(eq(icd10Codes.code, "Z99.0000"))
      expect(rows).toHaveLength(1)
      expect(rows[0]?.code).toBe("Z99.0000")
    })

    // clinic_app cannot write to icd10_codes; clinic_auth cannot read icd10_codes
    for (const runDenied of [
      () =>
        testDb.database.transaction(async (tx) => {
          await tx.setRole("clinic_app")
          await tx.orm.insert(icd10Codes).values({
            code: "Z99.0001",
            labelEn: "Denied",
            searchText: "z99.0001",
          })
        }),
      () =>
        testDb.database.transaction(async (tx) => {
          await tx.setRole("clinic_app")
          await tx.orm
            .update(icd10Codes)
            .set({ labelEn: "Denied" })
            .where(eq(icd10Codes.code, "Z99.0000"))
        }),
      () =>
        testDb.database.transaction(async (tx) => {
          await tx.setRole("clinic_app")
          await tx.orm.delete(icd10Codes).where(eq(icd10Codes.code, "Z99.0000"))
        }),
      () =>
        testDb.database.transaction(async (tx) => {
          await tx.setRole("clinic_auth")
          await tx.orm.select().from(icd10Codes)
        }),
    ]) {
      await expect(runDenied()).rejects.toSatisfy(
        (error: unknown) => getSqlState(error) === "42501",
      )
    }

    // Lowercase ICD-10 code rejected under admin with 23514
    await expect(
      testDb.admin.query(
        "INSERT INTO public.icd10_codes (code, label_en, search_text) VALUES ($1, $2, $3)",
        ["z99.0000", "Lowercase", "z99.0000"],
      ),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23514")

    // Condition referencing missing icd10_code rejected under A with 23503
    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(conditions).values({
          id: CONDITION_BAD,
          clinicId: CLINIC_A,
          patientId: PATIENT_A1,
          icd10Code: "Z99.9999",
          text: "Missing ICD Code",
          status: "active",
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23503")
  })
})
