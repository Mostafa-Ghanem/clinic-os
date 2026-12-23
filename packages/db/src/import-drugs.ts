import { fileURLToPath } from "node:url"
import { createDatabase, type Database, openPglite } from "./db.ts"
import { runMigrations } from "./migrate.ts"
import {
  drugIngredients,
  drugInteractions,
  drugs,
} from "./schema/prescriptions.ts"

export interface SyntheticDrugFixture {
  readonly id: string
  readonly edaRegNo: string
  readonly tradeNameAr: string
  readonly tradeNameEn: string
  readonly ingredientCode: string
}

export const SYNTHETIC_DRUG_FIXTURES: readonly SyntheticDrugFixture[] = [
  {
    id: "018f0f0f-0000-7000-8000-000000000001",
    edaRegNo: "SYN-01",
    tradeNameAr: "دواء تجريبي أ",
    tradeNameEn: "Synthetic Drug A",
    ingredientCode: "SYN-A",
  },
  {
    id: "018f0f0f-0000-7000-8000-000000000002",
    edaRegNo: "SYN-02",
    tradeNameAr: "دواء تجريبي ب",
    tradeNameEn: "Synthetic Drug B",
    ingredientCode: "SYN-B",
  },
  {
    id: "018f0f0f-0000-7000-8000-000000000003",
    edaRegNo: "SYN-03",
    tradeNameAr: "دواء تجريبي ج",
    tradeNameEn: "Synthetic Drug C",
    ingredientCode: "SYN-C",
  },
]

export const SYNTHETIC_INTERACTION_FIXTURES = [
  {
    ingredientA: "SYN-A",
    ingredientB: "SYN-B",
    severity: "severe",
    note: "Synthetic fixture",
  },
  {
    ingredientA: "SYN-B",
    ingredientB: "SYN-C",
    severity: "moderate",
    note: "Synthetic fixture",
  },
] as const

export interface DrugImportTotals {
  readonly drugs: number
  readonly ingredients: number
  readonly interactions: number
}

function buildSearchText(tradeNameAr: string): string {
  return tradeNameAr.normalize("NFC").trim().toLowerCase()
}

export async function importSyntheticDrugs(
  admin: Database,
): Promise<DrugImportTotals> {
  return admin.transaction(async (tx) => {
    for (const fixture of SYNTHETIC_DRUG_FIXTURES) {
      const searchText = buildSearchText(fixture.tradeNameAr)
      await tx.orm
        .insert(drugs)
        .values({
          id: fixture.id,
          tradeNameAr: fixture.tradeNameAr,
          tradeNameEn: fixture.tradeNameEn,
          form: "synthetic tablet",
          strength: "synthetic",
          manufacturer: null,
          pricePiastres: null,
          edaRegNo: fixture.edaRegNo,
          searchText,
          deletedAt: null,
        })
        .onConflictDoUpdate({
          target: drugs.edaRegNo,
          set: {
            tradeNameAr: fixture.tradeNameAr,
            tradeNameEn: fixture.tradeNameEn,
            form: "synthetic tablet",
            strength: "synthetic",
            manufacturer: null,
            pricePiastres: null,
            searchText,
            deletedAt: null,
          },
        })

      await tx.orm
        .insert(drugIngredients)
        .values({
          drugId: fixture.id,
          ingredientCode: fixture.ingredientCode,
          amount: "synthetic",
        })
        .onConflictDoUpdate({
          target: [drugIngredients.drugId, drugIngredients.ingredientCode],
          set: { amount: "synthetic" },
        })
    }

    for (const interaction of SYNTHETIC_INTERACTION_FIXTURES) {
      await tx.orm
        .insert(drugInteractions)
        .values({
          ingredientA: interaction.ingredientA,
          ingredientB: interaction.ingredientB,
          severity: interaction.severity,
          note: interaction.note,
        })
        .onConflictDoUpdate({
          target: [drugInteractions.ingredientA, drugInteractions.ingredientB],
          set: {
            severity: interaction.severity,
            note: interaction.note,
          },
        })
    }

    return {
      drugs: SYNTHETIC_DRUG_FIXTURES.length,
      ingredients: SYNTHETIC_DRUG_FIXTURES.length,
      interactions: SYNTHETIC_INTERACTION_FIXTURES.length,
    }
  })
}

async function main(): Promise<void> {
  const memory = process.argv.includes("--memory")
  const migrationUrl = process.env.CLINIC_MIGRATION_URL
  if (!memory && migrationUrl) {
    await runMigrations({ mode: "postgres", url: migrationUrl })
    const db = createDatabase({ mode: "postgres", url: migrationUrl })
    try {
      const totals = await importSyntheticDrugs(db)
      console.log(
        `Imported ${totals.drugs} drugs, ${totals.ingredients} ingredients, ${totals.interactions} interactions`,
      )
    } finally {
      await db.close()
    }
    return
  }

  const dataDir = memory
    ? undefined
    : fileURLToPath(new URL("../../../.turbo/clinic-pg", import.meta.url))
  const client = await openPglite(dataDir)
  await runMigrations({ mode: "pglite", client })
  const db = createDatabase({ mode: "pglite", client })
  try {
    const totals = await importSyntheticDrugs(db)
    console.log(
      `Imported ${totals.drugs} drugs, ${totals.ingredients} ingredients, ${totals.interactions} interactions`,
    )
  } finally {
    await db.close()
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch(() => {
    console.error("Synthetic drug import failed")
    process.exitCode = 1
  })
}
