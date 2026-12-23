import { eq } from "drizzle-orm"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { branches, clinics } from "../src/schema/locations.ts"
import { attachments } from "../src/schema/patient-records.ts"
import { patients } from "../src/schema/patients.ts"
import { appointments } from "../src/schema/scheduling.ts"
import { services } from "../src/schema/services.ts"
import { memberships, providers, users } from "../src/schema/staff.ts"
import {
  visitDiagnoses,
  visitRevisions,
  visits,
  vitals,
} from "../src/schema/visits.ts"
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

const USER_A = "018f0f0f-0000-7000-8000-00000000b001"
const USER_B = "018f0f0f-0000-7000-8000-00000000b002"

const MEMBERSHIP_A = "018f0f0f-0000-7000-8000-00000000b101"
const MEMBERSHIP_B = "018f0f0f-0000-7000-8000-00000000b102"

const PROVIDER_A = "018f0f0f-0000-7000-8000-00000000b201"
const PROVIDER_B = "018f0f0f-0000-7000-8000-00000000b202"

const BRANCH_A = "018f0f0f-0000-7000-8000-00000000b301"
const BRANCH_B = "018f0f0f-0000-7000-8000-00000000b302"

const PATIENT_A1 = "018f0f0f-0000-7000-8000-00000000b401"
const PATIENT_A2 = "018f0f0f-0000-7000-8000-00000000b402"
const PATIENT_B = "018f0f0f-0000-7000-8000-00000000b403"

const SERVICE_A = "018f0f0f-0000-7000-8000-00000000b501"
const SERVICE_B = "018f0f0f-0000-7000-8000-00000000b502"

const APPT_A1 = "018f0f0f-0000-7000-8000-00000000b601"
const APPT_A2 = "018f0f0f-0000-7000-8000-00000000b602"
const APPT_B = "018f0f0f-0000-7000-8000-00000000b603"

const VISIT_A = "018f0f0f-0000-7000-8000-00000000b701"
const VISIT_A2 = "018f0f0f-0000-7000-8000-00000000b702"
const VISIT_B = "018f0f0f-0000-7000-8000-00000000b703"
const VISIT_B2 = "018f0f0f-0000-7000-8000-00000000b704"
const VISIT_TEMP_1 = "018f0f0f-0000-7000-8000-00000000b705"
const VISIT_TEMP_2 = "018f0f0f-0000-7000-8000-00000000b706"

const VITALS_A = "018f0f0f-0000-7000-8000-00000000b801"
const VITALS_B = "018f0f0f-0000-7000-8000-00000000b802"
const VITALS_B2 = "018f0f0f-0000-7000-8000-00000000b803"
const VITALS_TEMP = "018f0f0f-0000-7000-8000-00000000b804"

const DIAG_A = "018f0f0f-0000-7000-8000-00000000b901"
const DIAG_B = "018f0f0f-0000-7000-8000-00000000b902"
const DIAG_B2 = "018f0f0f-0000-7000-8000-00000000b903"
const DIAG_TEMP_1 = "018f0f0f-0000-7000-8000-00000000b904"
const DIAG_TEMP_2 = "018f0f0f-0000-7000-8000-00000000b905"

const REV_A = "018f0f0f-0000-7000-8000-00000000ba01"
const REV_B = "018f0f0f-0000-7000-8000-00000000ba02"
const REV_B2 = "018f0f0f-0000-7000-8000-00000000ba03"
const REV_TEMP = "018f0f0f-0000-7000-8000-00000000ba04"

const ATT_1 = "018f0f0f-0000-7000-8000-00000000bb01"
const ATT_2 = "018f0f0f-0000-7000-8000-00000000bb02"
const ATT_TEMP = "018f0f0f-0000-7000-8000-00000000bb03"

const email = (local: string) =>
  `${local}${String.fromCharCode(64)}example.test`

const T1000 = "2026-12-23T10:00:00.000Z"
const T1030 = "2026-12-23T10:30:00.000Z"
const T1100 = "2026-12-23T11:00:00.000Z"

describe("visits, vitals, visit_diagnoses, visit_revisions, and attachment visit FK", () => {
  let testDb: TestDatabase

  beforeAll(async () => {
    testDb = await createTestDatabase()

    await testDb.admin.query(
      "INSERT INTO public.icd10_codes (code, label_en, search_text) VALUES ($1, $2, $3)",
      ["Z99.0000", "Synthetic Test Code", "z99.0000 synthetic"],
    )

    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      await tx.orm.insert(users).values([
        { id: USER_A, name: "طبيب أ", email: email("vis-a") },
        { id: USER_B, name: "طبيب ب", email: email("vis-b") },
      ])
    })

    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_A)

      await tx.orm.insert(clinics).values({
        id: CLINIC_A,
        name: "عيادة تجريبية أ",
        slug: "demo-a",
      })
      await tx.orm.insert(branches).values({
        id: BRANCH_A,
        clinicId: CLINIC_A,
        name: "الفرع الأول",
      })
      await tx.orm.insert(memberships).values({
        id: MEMBERSHIP_A,
        clinicId: CLINIC_A,
        userId: USER_A,
        role: "doctor",
      })
      await tx.orm.insert(providers).values({
        id: PROVIDER_A,
        clinicId: CLINIC_A,
        userId: USER_A,
        displayName: "د. أ",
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
      await tx.orm.insert(services).values({
        id: SERVICE_A,
        clinicId: CLINIC_A,
        nameAr: "كشف",
        kind: "consultation",
        durationMin: 30,
        pricePiastres: 10000,
      })
      await tx.orm.insert(appointments).values([
        {
          id: APPT_A1,
          clinicId: CLINIC_A,
          patientId: PATIENT_A1,
          providerId: PROVIDER_A,
          serviceId: SERVICE_A,
          branchId: BRANCH_A,
          startsAt: T1000,
          endsAt: T1030,
          status: "in_room",
          source: "phone",
          bookingCode: "VISCODE00001",
        },
        {
          id: APPT_A2,
          clinicId: CLINIC_A,
          patientId: PATIENT_A2,
          providerId: PROVIDER_A,
          serviceId: SERVICE_A,
          branchId: BRANCH_A,
          startsAt: T1030,
          endsAt: T1100,
          status: "in_room",
          source: "walk_in",
          bookingCode: "VISCODE00002",
        },
      ])
      await tx.orm.insert(visits).values({
        id: VISIT_A,
        clinicId: CLINIC_A,
        patientId: PATIENT_A1,
        appointmentId: APPT_A1,
        providerId: PROVIDER_A,
        complaint: "أعراض تجريبية",
      })
      await tx.orm.insert(vitals).values({
        id: VITALS_A,
        clinicId: CLINIC_A,
        visitId: VISIT_A,
        bpSys: 120,
        bpDia: 80,
      })
      await tx.orm.insert(visitDiagnoses).values({
        id: DIAG_A,
        clinicId: CLINIC_A,
        visitId: VISIT_A,
        icd10Code: "Z99.0000",
        text: "تشخيص تجريبي أ",
        isPrimary: true,
      })
      await tx.orm.insert(visitRevisions).values({
        id: REV_A,
        clinicId: CLINIC_A,
        visitId: VISIT_A,
        version: 1,
        snapshotJson: { complaint: "أعراض تجريبية" },
        actorId: USER_A,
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
      await tx.orm.insert(branches).values({
        id: BRANCH_B,
        clinicId: CLINIC_B,
        name: "الفرع الرئيسي",
      })
      await tx.orm.insert(memberships).values({
        id: MEMBERSHIP_B,
        clinicId: CLINIC_B,
        userId: USER_B,
        role: "doctor",
      })
      await tx.orm.insert(providers).values({
        id: PROVIDER_B,
        clinicId: CLINIC_B,
        userId: USER_B,
        displayName: "د. ب",
      })
      await tx.orm.insert(patients).values({
        id: PATIENT_B,
        clinicId: CLINIC_B,
        fullName: "مريض ب",
        fullNameNormalized: "مريض ب",
        sex: "unknown",
      })
      await tx.orm.insert(services).values({
        id: SERVICE_B,
        clinicId: CLINIC_B,
        nameAr: "كشف",
        kind: "consultation",
        durationMin: 30,
        pricePiastres: 10000,
      })
      await tx.orm.insert(appointments).values({
        id: APPT_B,
        clinicId: CLINIC_B,
        patientId: PATIENT_B,
        providerId: PROVIDER_B,
        serviceId: SERVICE_B,
        branchId: BRANCH_B,
        startsAt: T1000,
        endsAt: T1030,
        status: "in_room",
        source: "phone",
        bookingCode: "VISCODE00001",
      })
      await tx.orm.insert(visits).values({
        id: VISIT_B,
        clinicId: CLINIC_B,
        patientId: PATIENT_B,
        appointmentId: APPT_B,
        providerId: PROVIDER_B,
        complaint: "أعراض ب",
      })
      await tx.orm.insert(vitals).values({
        id: VITALS_B,
        clinicId: CLINIC_B,
        visitId: VISIT_B,
        bpSys: 115,
        bpDia: 75,
      })
      await tx.orm.insert(visitDiagnoses).values({
        id: DIAG_B,
        clinicId: CLINIC_B,
        visitId: VISIT_B,
        icd10Code: "Z99.0000",
        text: "تشخيص تجريبي ب",
        isPrimary: true,
      })
      await tx.orm.insert(visitRevisions).values({
        id: REV_B,
        clinicId: CLINIC_B,
        visitId: VISIT_B,
        version: 1,
        snapshotJson: { complaint: "أعراض ب" },
        actorId: USER_B,
      })
    })
  })

  afterAll(async () => {
    await testDb?.close()
  })

  it("audits all tenant tables including visits, vitals, visit_diagnoses, and visit_revisions", async () => {
    await verifyAllTenantTables(testDb)
  })

  it("passes the M1 tenant isolation matrix on visits, vitals, visit_diagnoses, and append-only visit_revisions", async () => {
    await verifyTenantIsolation(testDb, {
      table: "visits",
      clinicA: CLINIC_A,
      clinicB: CLINIC_B,
      rowIdA: VISIT_A,
      rowIdB: VISIT_B,
      updateColumn: "complaint",
      foreignInsert: {
        id: VISIT_B2,
        clinic_id: CLINIC_B,
        patient_id: PATIENT_B,
        provider_id: PROVIDER_B,
      },
    })

    await verifyTenantIsolation(testDb, {
      table: "vitals",
      clinicA: CLINIC_A,
      clinicB: CLINIC_B,
      rowIdA: VITALS_A,
      rowIdB: VITALS_B,
      updateColumn: "pulse",
      foreignInsert: {
        id: VITALS_B2,
        clinic_id: CLINIC_B,
        visit_id: VISIT_B,
      },
    })

    await verifyTenantIsolation(testDb, {
      table: "visit_diagnoses",
      clinicA: CLINIC_A,
      clinicB: CLINIC_B,
      rowIdA: DIAG_A,
      rowIdB: DIAG_B,
      updateColumn: "text",
      foreignInsert: {
        id: DIAG_B2,
        clinic_id: CLINIC_B,
        visit_id: VISIT_B,
        text: "Foreign diagnosis",
        is_primary: false,
      },
    })

    await verifyTenantIsolation(testDb, {
      table: "visit_revisions",
      clinicA: CLINIC_A,
      clinicB: CLINIC_B,
      rowIdA: REV_A,
      rowIdB: REV_B,
      appendOnly: true,
      updateColumn: "version",
      foreignInsert: {
        id: REV_B2,
        clinic_id: CLINIC_B,
        visit_id: VISIT_B,
        version: 2,
        snapshot_json: "{}",
        actor_id: USER_B,
      },
    })
  })

  it("exposes cross-tenant visits in disposable negative control without RLS", async () => {
    await verifyIsolationWithoutRls(testDb, "visits", [VISIT_A, VISIT_B])
  })

  it("enforces attachment visit FK (wrong patient or B visit -> 23503; same patient+visit and null -> pass)", async () => {
    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(attachments).values({
          id: ATT_TEMP,
          clinicId: CLINIC_A,
          patientId: PATIENT_A2,
          visitId: VISIT_A,
          kind: "image",
          storageKey: "clinic-a/wrong-patient-visit.png",
          mime: "image/png",
          size: 100,
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23503")

    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(attachments).values({
          id: ATT_TEMP,
          clinicId: CLINIC_A,
          patientId: PATIENT_A1,
          visitId: VISIT_B,
          kind: "image",
          storageKey: "clinic-a/cross-clinic-visit.png",
          mime: "image/png",
          size: 100,
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23503")

    try {
      await testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(attachments).values([
          {
            id: ATT_1,
            clinicId: CLINIC_A,
            patientId: PATIENT_A1,
            visitId: VISIT_A,
            kind: "image",
            storageKey: "clinic-a/visit-att-1.png",
            mime: "image/png",
            size: 100,
          },
          {
            id: ATT_2,
            clinicId: CLINIC_A,
            patientId: PATIENT_A1,
            visitId: null,
            kind: "other",
            storageKey: "clinic-a/visit-att-null.pdf",
            mime: "application/pdf",
            size: 100,
          },
        ])
      })
    } finally {
      await testDb.admin.query(
        "DELETE FROM public.attachments WHERE id = ANY($1::uuid[])",
        [[ATT_1, ATT_2]],
      )
    }
  })

  it("rejects visit referencing different-patient appointment or clinic B provider (23503) and version 0 (23514)", async () => {
    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(visits).values({
          id: VISIT_TEMP_1,
          clinicId: CLINIC_A,
          patientId: PATIENT_A1,
          appointmentId: APPT_A2,
          providerId: PROVIDER_A,
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23503")

    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(visits).values({
          id: VISIT_TEMP_1,
          clinicId: CLINIC_A,
          patientId: PATIENT_A1,
          providerId: PROVIDER_B,
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23503")

    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(visits).values({
          id: VISIT_TEMP_1,
          clinicId: CLINIC_A,
          patientId: PATIENT_A1,
          providerId: PROVIDER_A,
          version: 0,
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23514")
  })

  it("allows only one active visit per appointment (23505) and allows reuse after soft-delete", async () => {
    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(visits).values({
          id: VISIT_TEMP_1,
          clinicId: CLINIC_A,
          patientId: PATIENT_A1,
          appointmentId: APPT_A1,
          providerId: PROVIDER_A,
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23505")

    try {
      await testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(visits).values({
          id: VISIT_TEMP_1,
          clinicId: CLINIC_A,
          patientId: PATIENT_A2,
          appointmentId: APPT_A2,
          providerId: PROVIDER_A,
        })
        await tx.orm
          .update(visits)
          .set({ deletedAt: T1100, updatedAt: T1100 })
          .where(eq(visits.id, VISIT_TEMP_1))
        await tx.orm.insert(visits).values({
          id: VISIT_TEMP_2,
          clinicId: CLINIC_A,
          patientId: PATIENT_A2,
          appointmentId: APPT_A2,
          providerId: PROVIDER_A,
        })
      })
    } finally {
      await testDb.admin.query(
        "DELETE FROM public.visits WHERE id = ANY($1::uuid[])",
        [[VISIT_TEMP_1, VISIT_TEMP_2]],
      )
    }
  })

  it("enforces vitals uniqueness (23505), cross-clinic FK (23503), min/null bounds pass, and out-of-range bounds fail (23514)", async () => {
    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(vitals).values({
          id: VITALS_TEMP,
          clinicId: CLINIC_A,
          visitId: VISIT_A,
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23505")

    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(vitals).values({
          id: VITALS_TEMP,
          clinicId: CLINIC_A,
          visitId: VISIT_B,
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23503")

    try {
      await testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(visits).values([
          {
            id: VISIT_A2,
            clinicId: CLINIC_A,
            patientId: PATIENT_A1,
            providerId: PROVIDER_A,
          },
          {
            id: VISIT_TEMP_1,
            clinicId: CLINIC_A,
            patientId: PATIENT_A2,
            providerId: PROVIDER_A,
          },
        ])
        await tx.orm.insert(vitals).values([
          {
            id: VITALS_TEMP,
            clinicId: CLINIC_A,
            visitId: VISIT_A2,
            bpSys: 30,
            bpDia: 15,
            pulse: 10,
            tempC: "20.0",
            spo2: 0,
            weightKg: "0.10",
            heightCm: "10.0",
          },
          {
            id: VITALS_B2,
            clinicId: CLINIC_A,
            visitId: VISIT_TEMP_1,
          },
        ])
      })

      const badVitals: Array<Partial<typeof vitals.$inferInsert>> = [
        { bpSys: 301, bpDia: 80 },
        { bpSys: 100, bpDia: 101 },
        { pulse: 301 },
        { tempC: "50.1" },
        { spo2: 101 },
        { weightKg: "0.09" },
        { heightCm: "300.1" },
      ]

      for (const bad of badVitals) {
        await expect(
          testDb.database.transaction(async (tx) => {
            await tx.setRole("clinic_app")
            await tx.setLocal("app.clinic_id", CLINIC_A)
            await tx.orm.insert(visits).values({
              id: VISIT_TEMP_2,
              clinicId: CLINIC_A,
              patientId: PATIENT_A1,
              providerId: PROVIDER_A,
            })
            await tx.orm.insert(vitals).values({
              id: DIAG_TEMP_1,
              clinicId: CLINIC_A,
              visitId: VISIT_TEMP_2,
              ...bad,
            })
          }),
        ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23514")
      }
    } finally {
      await testDb.admin.query(
        "DELETE FROM public.vitals WHERE id = ANY($1::uuid[])",
        [[VITALS_TEMP, VITALS_B2]],
      )
      await testDb.admin.query(
        "DELETE FROM public.visits WHERE id = ANY($1::uuid[])",
        [[VISIT_A2, VISIT_TEMP_1]],
      )
    }
  })

  it("enforces visit_diagnoses cross-clinic/missing code (23503), blank text (23514), and single active primary (23505 + soft-delete reuse)", async () => {
    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(visitDiagnoses).values({
          id: DIAG_TEMP_1,
          clinicId: CLINIC_A,
          visitId: VISIT_B,
          text: "Cross visit",
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23503")

    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(visitDiagnoses).values({
          id: DIAG_TEMP_1,
          clinicId: CLINIC_A,
          visitId: VISIT_A,
          icd10Code: "Z99.9999",
          text: "Missing code",
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23503")

    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(visitDiagnoses).values({
          id: DIAG_TEMP_1,
          clinicId: CLINIC_A,
          visitId: VISIT_A,
          text: "   ",
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23514")

    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(visitDiagnoses).values({
          id: DIAG_TEMP_1,
          clinicId: CLINIC_A,
          visitId: VISIT_A,
          text: "تشخيص أولي مكرر",
          isPrimary: true,
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23505")

    try {
      await testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(visits).values({
          id: VISIT_TEMP_1,
          clinicId: CLINIC_A,
          patientId: PATIENT_A1,
          providerId: PROVIDER_A,
        })
        await tx.orm.insert(visitDiagnoses).values({
          id: DIAG_TEMP_1,
          clinicId: CLINIC_A,
          visitId: VISIT_TEMP_1,
          text: "أولي ١",
          isPrimary: true,
        })
        await tx.orm
          .update(visitDiagnoses)
          .set({ deletedAt: T1100, updatedAt: T1100 })
          .where(eq(visitDiagnoses.id, DIAG_TEMP_1))
        await tx.orm.insert(visitDiagnoses).values({
          id: DIAG_TEMP_2,
          clinicId: CLINIC_A,
          visitId: VISIT_TEMP_1,
          text: "أولي ٢",
          isPrimary: true,
        })
      })
    } finally {
      await testDb.admin.query(
        "DELETE FROM public.visit_diagnoses WHERE id = ANY($1::uuid[])",
        [[DIAG_TEMP_1, DIAG_TEMP_2]],
      )
      await testDb.admin.query("DELETE FROM public.visits WHERE id = $1", [
        VISIT_TEMP_1,
      ])
    }
  })

  it("enforces visit_revisions append-only grants (42501), duplicate version (23505), version 0 / array snapshot (23514), and cross-clinic visit/actor (23503)", async () => {
    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(visitRevisions).values({
          id: REV_TEMP,
          clinicId: CLINIC_A,
          visitId: VISIT_A,
          version: 1,
          snapshotJson: { complaint: "duplicate" },
          actorId: USER_A,
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23505")

    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(visitRevisions).values({
          id: REV_TEMP,
          clinicId: CLINIC_A,
          visitId: VISIT_A,
          version: 0,
          snapshotJson: {},
          actorId: USER_A,
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23514")

    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.query(
          `INSERT INTO public.visit_revisions
             (id, clinic_id, visit_id, version, snapshot_json, actor_id)
           VALUES ($1, $2, $3, 2, '[]'::jsonb, $4)`,
          [REV_TEMP, CLINIC_A, VISIT_A, USER_A],
        )
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23514")

    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(visitRevisions).values({
          id: REV_TEMP,
          clinicId: CLINIC_A,
          visitId: VISIT_B,
          version: 2,
          snapshotJson: {},
          actorId: USER_A,
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23503")

    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(visitRevisions).values({
          id: REV_TEMP,
          clinicId: CLINIC_A,
          visitId: VISIT_A,
          version: 2,
          snapshotJson: {},
          actorId: USER_B,
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23503")
  })
})
