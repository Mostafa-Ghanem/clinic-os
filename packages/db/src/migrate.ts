import { fileURLToPath } from "node:url"
import type { PGlite } from "@electric-sql/pglite"
import { drizzle as drizzlePostgres } from "drizzle-orm/node-postgres"
import { migrate as migratePostgres } from "drizzle-orm/node-postgres/migrator"
import { drizzle as drizzlePglite } from "drizzle-orm/pglite"
import { migrate as migratePglite } from "drizzle-orm/pglite/migrator"
import { Pool } from "pg"
import { openPglite } from "./db.ts"

export type MigrationOptions =
  | { mode: "pglite"; client?: PGlite; dataDir?: string }
  | { mode: "postgres"; url: string }

const migrationsFolder = fileURLToPath(new URL("../drizzle", import.meta.url))

export async function runMigrations(options: MigrationOptions): Promise<void> {
  if (options.mode === "pglite") {
    const ownsClient = options.client === undefined
    const client = options.client ?? (await openPglite(options.dataDir))
    try {
      await migratePglite(drizzlePglite(client), { migrationsFolder })
    } finally {
      if (ownsClient) await client.close()
    }
    return
  }

  const pool = new Pool({ connectionString: options.url })
  try {
    await migratePostgres(drizzlePostgres(pool), { migrationsFolder })
  } finally {
    await pool.end()
  }
}

async function main(): Promise<void> {
  const memory = process.argv.includes("--memory")
  const migrationUrl = process.env.CLINIC_MIGRATION_URL
  if (!memory && migrationUrl) {
    await runMigrations({ mode: "postgres", url: migrationUrl })
    return
  }

  const dataDir = memory
    ? undefined
    : fileURLToPath(new URL("../../../.turbo/clinic-pg", import.meta.url))
  const client = await openPglite(dataDir)
  try {
    await runMigrations({ mode: "pglite", client })
  } finally {
    await client.close()
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch(() => {
    console.error("Database migration failed")
    process.exitCode = 1
  })
}
