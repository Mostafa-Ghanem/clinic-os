import { fileURLToPath } from "node:url"
import { createDatabase, type Database, openPglite } from "./db.ts"
import { runMigrations } from "./migrate.ts"
import { icd10Codes } from "./schema/patient-records.ts"

export interface SyntheticIcdFixture {
  readonly code: string
  readonly labelEn: string
  readonly labelAr: string | null
}

export const SYNTHETIC_ICD_FIXTURES: readonly SyntheticIcdFixture[] = [
  {
    code: "Z99.ZZ01",
    labelEn: "Synthetic Alpha",
    labelAr: "تشخيص تجريبي أ",
  },
  {
    code: "Z99.ZZ02",
    labelEn: "Synthetic Beta",
    labelAr: null,
  },
]

function buildSearchText(fixture: SyntheticIcdFixture): string {
  return (fixture.labelAr ?? fixture.labelEn)
    .normalize("NFC")
    .trim()
    .toLowerCase()
}

export async function importSyntheticIcd(admin: Database): Promise<number> {
  return admin.transaction(async (tx) => {
    for (const fixture of SYNTHETIC_ICD_FIXTURES) {
      const searchText = buildSearchText(fixture)
      await tx.orm
        .insert(icd10Codes)
        .values({
          code: fixture.code,
          labelEn: fixture.labelEn,
          labelAr: fixture.labelAr,
          searchText,
        })
        .onConflictDoUpdate({
          target: icd10Codes.code,
          set: {
            labelEn: fixture.labelEn,
            labelAr: fixture.labelAr,
            searchText,
          },
        })
    }
    return SYNTHETIC_ICD_FIXTURES.length
  })
}

async function main(): Promise<void> {
  const memory = process.argv.includes("--memory")
  const migrationUrl = process.env.CLINIC_MIGRATION_URL
  if (!memory && migrationUrl) {
    await runMigrations({ mode: "postgres", url: migrationUrl })
    const db = createDatabase({ mode: "postgres", url: migrationUrl })
    try {
      const count = await importSyntheticIcd(db)
      console.log(`Imported ${count} synthetic ICD-10 fixtures`)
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
    const count = await importSyntheticIcd(db)
    console.log(`Imported ${count} synthetic ICD-10 fixtures`)
  } finally {
    await db.close()
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch(() => {
    console.error("Synthetic ICD-10 import failed")
    process.exitCode = 1
  })
}
