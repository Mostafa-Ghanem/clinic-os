import { eq } from "drizzle-orm"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { clinics } from "../src/schema/locations.ts"
import { patients } from "../src/schema/patients.ts"
import {
  drugIngredients,
  drugInteractions,
  drugs,
  prescriptionItems,
  prescriptions,
} from "../src/schema/prescriptions.ts"
import { memberships, providers, users } from "../src/schema/staff.ts"
import { visits } from "../src/schema/visits.ts"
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

const USER_A = "018f0f0f-0000-7000-8000-00000000c001"
const USER_B = "018f0f0f-0000-7000-8000-00000000c002"

const MEMBERSHIP_A = "018f0f0f-0000-7000-8000-00000000c101"
const MEMBERSHIP_B = "018f0f0f-0000-7000-8000-00000000c102"

const PROVIDER_A = "018f0f0f-0000-7000-8000-00000000c201"
const PROVIDER_B = "018f0f0f-0000-7000-8000-00000000c202"

const PATIENT_A1 = "018f0f0f-0000-7000-8000-00000000c301"
const PATIENT_A2 = "018f0f0f-0000-7000-8000-00000000c302"
const PATIENT_B = "018f0f0f-0000-7000-8000-00000000c303"

const VISIT_A1 = "018f0f0f-0000-7000-8000-00000000c401"
const VISIT_A2 = "018f0f0f-0000-7000-8000-00000000c402"
const VISIT_B = "018f0f0f-0000-7000-8000-00000000c403"

const DRUG_1 = "018f0f0f-0000-7000-8000-00000000c501"
const DRUG_2 = "018f0f0f-0000-7000-8000-00000000c502"
const DRUG_MISSING = "018f0f0f-0000-7000-8000-00000000c599"

const RX_A = "018f0f0f-0000-7000-8000-00000000c601"
const RX_B = "018f0f0f-0000-7000-8000-00000000c602"
const RX_B2 = "018f0f0f-0000-7000-8000-00000000c603"
const RX_TEMP = "018f0f0f-0000-7000-8000-00000000c604"

const ITEM_A = "018f0f0f-0000-7000-8000-00000000c701"
const ITEM_B = "018f0f0f-0000-7000-8000-00000000c702"
const ITEM_B2 = "018f0f0f-0000-7000-8000-00000000c703"
const ITEM_TEMP_1 = "018f0f0f-0000-7000-8000-00000000c704"
const ITEM_TEMP_2 = "018f0f0f-0000-7000-8000-00000000c705"

const email = (local: string) =>
  `${local}${String.fromCharCode(64)}example.test`

const T1200 = "2026-12-23T12:00:00.000Z"

describe("drug catalog, prescriptions, and prescription_items schema and isolation", () => {
  let testDb: TestDatabase

  beforeAll(async () => {
    testDb = await createTestDatabase()

    await testDb.admin.query(
      `INSERT INTO public.drugs
         (id, trade_name_ar, trade_name_en, form, strength, eda_reg_no, search_text)
       VALUES ($1, 'دواء تجريبي', 'Synthetic Drug', 'tablet', '500mg', 'EDA-SYNTH-001', 'synthetic drug 500mg')`,
      [DRUG_1],
    )
    await testDb.admin.query(
      `INSERT INTO public.drug_ingredients (drug_id, ingredient_code, amount)
       VALUES ($1, 'ING_ALPHA', '500mg')`,
      [DRUG_1],
    )
    await testDb.admin.query(
      `INSERT INTO public.drug_interactions (ingredient_a, ingredient_b, severity, note)
       VALUES ('ING_ALPHA', 'ING_BETA', 'moderate', 'Synthetic interaction note')`,
    )

    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      await tx.orm.insert(users).values([
        { id: USER_A, name: "طبيب أ", email: email("rx-a") },
        { id: USER_B, name: "طبيب ب", email: email("rx-b") },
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
      await tx.orm.insert(visits).values([
        {
          id: VISIT_A1,
          clinicId: CLINIC_A,
          patientId: PATIENT_A1,
          providerId: PROVIDER_A,
        },
        {
          id: VISIT_A2,
          clinicId: CLINIC_A,
          patientId: PATIENT_A2,
          providerId: PROVIDER_A,
        },
      ])
      await tx.orm.insert(prescriptions).values({
        id: RX_A,
        clinicId: CLINIC_A,
        visitId: VISIT_A1,
        patientId: PATIENT_A1,
      })
      await tx.orm.insert(prescriptionItems).values({
        id: ITEM_A,
        clinicId: CLINIC_A,
        prescriptionId: RX_A,
        drugId: DRUG_1,
        dose: "1 قرص",
        frequency: "كل 12 ساعة",
        duration: "5 أيام",
        position: 1,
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
      await tx.orm.insert(visits).values({
        id: VISIT_B,
        clinicId: CLINIC_B,
        patientId: PATIENT_B,
        providerId: PROVIDER_B,
      })
      await tx.orm.insert(prescriptions).values({
        id: RX_B,
        clinicId: CLINIC_B,
        visitId: VISIT_B,
        patientId: PATIENT_B,
      })
      await tx.orm.insert(prescriptionItems).values({
        id: ITEM_B,
        clinicId: CLINIC_B,
        prescriptionId: RX_B,
        freeText: "صنف حر تجريبي",
        dose: "5 مل",
        frequency: "مساءً",
        duration: "3 أيام",
        position: 1,
      })
    })
  })

  afterAll(async () => {
    await testDb?.close()
  })

  it("audits all tenant tables including prescriptions and prescription_items", async () => {
    await verifyAllTenantTables(testDb)
  })

  it("passes the M1 tenant isolation matrix on prescriptions and prescription_items", async () => {
    await verifyTenantIsolation(testDb, {
      table: "prescriptions",
      clinicA: CLINIC_A,
      clinicB: CLINIC_B,
      rowIdA: RX_A,
      rowIdB: RX_B,
      updateColumn: "advice",
      foreignInsert: {
        id: RX_B2,
        clinic_id: CLINIC_B,
        visit_id: VISIT_B,
        patient_id: PATIENT_B,
      },
    })

    await verifyTenantIsolation(testDb, {
      table: "prescription_items",
      clinicA: CLINIC_A,
      clinicB: CLINIC_B,
      rowIdA: ITEM_A,
      rowIdB: ITEM_B,
      updateColumn: "dose",
      foreignInsert: {
        id: ITEM_B2,
        clinic_id: CLINIC_B,
        prescription_id: RX_B,
        free_text: "Foreign",
        dose: "1",
        frequency: "1x",
        duration: "1d",
        position: 2,
      },
    })
  })

  it("exposes cross-tenant prescriptions in disposable negative control without RLS", async () => {
    await verifyIsolationWithoutRls(testDb, "prescriptions", [RX_A, RX_B])
  })

  it("rejects prescription with wrong patient/visit tuple (23503) and second prescription for same visit (23505)", async () => {
    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(prescriptions).values({
          id: RX_TEMP,
          clinicId: CLINIC_A,
          visitId: VISIT_A2,
          patientId: PATIENT_A1,
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23503")

    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(prescriptions).values({
          id: RX_TEMP,
          clinicId: CLINIC_A,
          visitId: VISIT_A1,
          patientId: PATIENT_A1,
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23505")
  })

  it("rejects cross-clinic prescription FK and missing drug_id on prescription_items with 23503", async () => {
    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(prescriptionItems).values({
          id: ITEM_TEMP_1,
          clinicId: CLINIC_A,
          prescriptionId: RX_B,
          freeText: "Cross",
          dose: "1",
          frequency: "1x",
          duration: "1d",
          position: 1,
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23503")

    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(prescriptionItems).values({
          id: ITEM_TEMP_1,
          clinicId: CLINIC_A,
          prescriptionId: RX_A,
          drugId: DRUG_MISSING,
          dose: "1",
          frequency: "1x",
          duration: "1d",
          position: 2,
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23503")
  })

  it("rejects two active items at the same position (23505) and allows position reuse after soft-delete", async () => {
    await expect(
      testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)
        await tx.orm.insert(prescriptionItems).values({
          id: ITEM_TEMP_1,
          clinicId: CLINIC_A,
          prescriptionId: RX_A,
          freeText: "مكرر الموضع",
          dose: "1",
          frequency: "1x",
          duration: "1d",
          position: 1,
        })
      }),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23505")

    try {
      await testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", CLINIC_A)

        await tx.orm.insert(prescriptionItems).values({
          id: ITEM_TEMP_1,
          clinicId: CLINIC_A,
          prescriptionId: RX_A,
          freeText: "مؤقت ١",
          dose: "1",
          frequency: "1x",
          duration: "1d",
          position: 2,
        })
        await tx.orm
          .update(prescriptionItems)
          .set({ deletedAt: T1200, updatedAt: T1200 })
          .where(eq(prescriptionItems.id, ITEM_TEMP_1))
        await tx.orm.insert(prescriptionItems).values({
          id: ITEM_TEMP_2,
          clinicId: CLINIC_A,
          prescriptionId: RX_A,
          freeText: "مؤقت ٢",
          dose: "2",
          frequency: "2x",
          duration: "2d",
          position: 2,
        })
      })
    } finally {
      await testDb.admin.query(
        "DELETE FROM public.prescription_items WHERE id = ANY($1::uuid[])",
        [[ITEM_TEMP_1, ITEM_TEMP_2]],
      )
    }
  })

  it("rejects position 0, both drug_id and free_text set, and neither set with 23514", async () => {
    const badItems: Array<Partial<typeof prescriptionItems.$inferInsert>> = [
      { drugId: DRUG_1, freeText: null, position: 0 },
      { drugId: DRUG_1, freeText: "Both set", position: 2 },
      { drugId: null, freeText: null, position: 2 },
    ]

    for (const bad of badItems) {
      await expect(
        testDb.database.transaction(async (tx) => {
          await tx.setRole("clinic_app")
          await tx.setLocal("app.clinic_id", CLINIC_A)
          await tx.orm.insert(prescriptionItems).values({
            id: ITEM_TEMP_1,
            clinicId: CLINIC_A,
            prescriptionId: RX_A,
            dose: "1",
            frequency: "1x",
            duration: "1d",
            drugId: bad.drugId ?? null,
            freeText: bad.freeText ?? null,
            position: bad.position ?? 2,
          })
        }),
      ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23514")
    }
  })

  it("allows clinic_app catalog SELECT without scope while denying clinic_app writes and clinic_auth reads with 42501", async () => {
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      expect(await tx.orm.select().from(drugs)).toHaveLength(1)
      expect(await tx.orm.select().from(drugIngredients)).toHaveLength(1)
      expect(await tx.orm.select().from(drugInteractions)).toHaveLength(1)
    })

    for (const runDenied of [
      () =>
        testDb.database.transaction(async (tx) => {
          await tx.setRole("clinic_app")
          await tx.orm.insert(drugs).values({
            id: DRUG_2,
            tradeNameAr: "ممنوع",
            form: "tablet",
            strength: "10mg",
            edaRegNo: "EDA-DENIED",
            searchText: "denied",
          })
        }),
      () =>
        testDb.database.transaction(async (tx) => {
          await tx.setRole("clinic_app")
          await tx.orm
            .update(drugs)
            .set({ form: "syrup" })
            .where(eq(drugs.id, DRUG_1))
        }),
      () =>
        testDb.database.transaction(async (tx) => {
          await tx.setRole("clinic_app")
          await tx.orm.delete(drugs).where(eq(drugs.id, DRUG_1))
        }),
      () =>
        testDb.database.transaction(async (tx) => {
          await tx.setRole("clinic_auth")
          await tx.orm.select().from(drugs)
        }),
      () =>
        testDb.database.transaction(async (tx) => {
          await tx.setRole("clinic_auth")
          await tx.orm.select().from(drugIngredients)
        }),
      () =>
        testDb.database.transaction(async (tx) => {
          await tx.setRole("clinic_auth")
          await tx.orm.select().from(drugInteractions)
        }),
    ]) {
      await expect(runDenied()).rejects.toSatisfy(
        (error: unknown) => getSqlState(error) === "42501",
      )
    }
  })

  it("rejects duplicate eda_reg_no (23505) and reversed or identical drug_interactions pairs (23514)", async () => {
    await expect(
      testDb.admin.query(
        `INSERT INTO public.drugs
           (id, trade_name_ar, form, strength, eda_reg_no, search_text)
         VALUES ($1, 'مكرر', 'tablet', '500mg', 'EDA-SYNTH-001', 'dup')`,
        [DRUG_2],
      ),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23505")

    await expect(
      testDb.admin.query(
        `INSERT INTO public.drug_interactions (ingredient_a, ingredient_b, severity, note)
         VALUES ('ING_BETA', 'ING_ALPHA', 'mild', 'Reversed')`,
      ),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23514")

    await expect(
      testDb.admin.query(
        `INSERT INTO public.drug_interactions (ingredient_a, ingredient_b, severity, note)
         VALUES ('ING_ALPHA', 'ING_ALPHA', 'mild', 'Identical')`,
      ),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23514")
  })
})
