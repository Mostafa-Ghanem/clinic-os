import { randomBytes } from "node:crypto"
import { Pool, types as pgTypes } from "pg"
import {
  createDatabase,
  type Database,
  openPglite,
  type QueryResult,
} from "../src/db.ts"
import { runMigrations } from "../src/migrate.ts"

export type TestDatabaseMode = "pglite" | "postgres"

export interface AdminClient {
  query<Row extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    params?: readonly unknown[],
  ): Promise<QueryResult<Row>>
}

export interface TestDatabase {
  database: Database
  admin: AdminClient
  close(): Promise<void>
  mode: TestDatabaseMode
}

const DB_IDENTIFIER_PATTERN = /^clinic_test_[0-9a-f]{24}$/
const HEX_PASSWORD_PATTERN = /^[0-9a-f]{48}$/
const temporalOids = new Set([1082, 1114, 1184])
const keepTemporalText = (value: string): string => value
const postgresTypeParser: typeof pgTypes.getTypeParser = (oid, format) =>
  temporalOids.has(Number(oid))
    ? keepTemporalText
    : pgTypes.getTypeParser(oid, format)

const replayHandlers = new WeakMap<TestDatabase, () => Promise<void>>()

export function getSqlState(error: unknown): string | undefined {
  let current: unknown = error
  while (typeof current === "object" && current !== null) {
    const candidate = current as { code?: unknown; cause?: unknown }
    if (typeof candidate.code === "string") {
      return candidate.code
    }
    current = candidate.cause
  }
  return undefined
}

export async function replayMigrations(testDb: TestDatabase): Promise<void> {
  const replay = replayHandlers.get(testDb)
  if (!replay) {
    throw new Error("Unknown TestDatabase instance")
  }
  await replay()
}

function resolveMode(): { mode: TestDatabaseMode; adminUrl?: string } {
  const requestedMode = process.env.CLINIC_TEST_DB_MODE?.trim()
  const adminUrl = process.env.CLINIC_TEST_ADMIN_URL?.trim()

  if (
    requestedMode &&
    requestedMode !== "pglite" &&
    requestedMode !== "postgres"
  ) {
    throw new Error(`Unsupported CLINIC_TEST_DB_MODE: ${requestedMode}`)
  }

  if (requestedMode === "pglite") {
    return { mode: "pglite" }
  }

  if (requestedMode === "postgres" || adminUrl) {
    if (!adminUrl) {
      throw new Error(
        "CLINIC_TEST_ADMIN_URL is required when PostgreSQL test mode is requested",
      )
    }
    return { mode: "postgres", adminUrl }
  }

  return { mode: "pglite" }
}

async function createPgliteTestDatabase(): Promise<TestDatabase> {
  const client = await openPglite()
  try {
    await runMigrations({ mode: "pglite", client })
  } catch (error) {
    await client.close()
    throw error
  }

  const database = createDatabase({ mode: "pglite", client })
  let closed = false

  const testDb: TestDatabase = {
    mode: "pglite",
    database,
    admin: {
      async query<
        Row extends Record<string, unknown> = Record<string, unknown>,
      >(sql: string, params: readonly unknown[] = []) {
        const result = await client.query<Row>(sql, [...params], {
          rowMode: "object",
        })
        return {
          rows: result.rows,
          rowCount:
            result.rowCount ?? result.affectedRows ?? result.rows.length,
        }
      },
    },
    async close() {
      if (closed) return
      closed = true
      await database.close()
    },
  }

  replayHandlers.set(testDb, async () => {
    await runMigrations({ mode: "pglite", client })
  })

  return testDb
}

async function provisionTestRuntimeRole(
  adminPool: Pool,
  dbName: string,
  runtimePassword: string,
): Promise<void> {
  if (!DB_IDENTIFIER_PATTERN.test(dbName)) {
    throw new Error(`Invalid test database identifier: ${dbName}`)
  }
  if (!HEX_PASSWORD_PATTERN.test(runtimePassword)) {
    throw new Error("Invalid generated runtime password")
  }

  const existing = await adminPool.query<{ exists: boolean }>(
    "SELECT EXISTS(SELECT 1 FROM pg_roles WHERE rolname = 'clinic_test_runtime') AS exists",
  )
  const exists = existing.rows[0]?.exists === true
  const roleFlags =
    "LOGIN PASSWORD '" +
    runtimePassword +
    "' NOINHERIT NOSUPERUSER NOCREATEROLE NOCREATEDB NOREPLICATION NOBYPASSRLS"

  if (exists) {
    await adminPool.query(`ALTER ROLE clinic_test_runtime WITH ${roleFlags}`)
  } else {
    await adminPool.query(`CREATE ROLE clinic_test_runtime ${roleFlags}`)
  }

  await adminPool.query(
    `GRANT CONNECT ON DATABASE ${dbName} TO clinic_test_runtime`,
  )
  await adminPool.query(
    "GRANT clinic_app TO clinic_test_runtime WITH INHERIT FALSE, SET TRUE",
  )
  await adminPool.query(
    "GRANT clinic_auth TO clinic_test_runtime WITH INHERIT FALSE, SET TRUE",
  )
  await adminPool.query(
    "GRANT clinic_public TO clinic_test_runtime WITH INHERIT FALSE, SET TRUE",
  )
}

async function createPostgresTestDatabase(
  adminUrl: string,
): Promise<TestDatabase> {
  const parsedAdminUrl = new URL(adminUrl)
  if (
    parsedAdminUrl.protocol !== "postgres:" &&
    parsedAdminUrl.protocol !== "postgresql:"
  ) {
    throw new Error("CLINIC_TEST_ADMIN_URL must use a postgres:// scheme")
  }

  const dbName = `clinic_test_${randomBytes(12).toString("hex")}`
  if (!DB_IDENTIFIER_PATTERN.test(dbName)) {
    throw new Error(`Invalid generated database name: ${dbName}`)
  }

  const maintenancePool = new Pool({
    connectionString: adminUrl,
    types: { getTypeParser: postgresTypeParser },
  })

  let testAdminPool: Pool | undefined
  let database: Database | undefined
  let dbCreated = false
  let closed = false

  const close = async () => {
    if (closed) return
    closed = true
    try {
      if (database) {
        await database.close()
      }
    } finally {
      try {
        if (testAdminPool) {
          await testAdminPool.end()
        }
      } finally {
        try {
          if (dbCreated) {
            await maintenancePool.query(`DROP DATABASE IF EXISTS ${dbName}`)
          }
        } finally {
          await maintenancePool.end()
        }
      }
    }
  }

  try {
    await maintenancePool.query(`CREATE DATABASE ${dbName}`)
    dbCreated = true

    const testAdminUrl = new URL(parsedAdminUrl.toString())
    testAdminUrl.pathname = `/${dbName}`
    const testAdminUrlString = testAdminUrl.toString()

    await runMigrations({ mode: "postgres", url: testAdminUrlString })

    testAdminPool = new Pool({
      connectionString: testAdminUrlString,
      types: { getTypeParser: postgresTypeParser },
    })

    const runtimePassword = randomBytes(24).toString("hex")
    await provisionTestRuntimeRole(testAdminPool, dbName, runtimePassword)

    const runtimeUrl = new URL(testAdminUrlString)
    runtimeUrl.username = "clinic_test_runtime"
    runtimeUrl.password = runtimePassword

    database = createDatabase({ mode: "postgres", url: runtimeUrl.toString() })

    const activeAdminPool = testAdminPool
    const testDb: TestDatabase = {
      mode: "postgres",
      database,
      admin: {
        async query<
          Row extends Record<string, unknown> = Record<string, unknown>,
        >(sql: string, params: readonly unknown[] = []) {
          const result = await activeAdminPool.query<Row>({
            text: sql,
            values: [...params],
          })
          return {
            rows: result.rows,
            rowCount: result.rowCount ?? result.rows.length,
          }
        },
      },
      close,
    }

    replayHandlers.set(testDb, async () => {
      await runMigrations({ mode: "postgres", url: testAdminUrlString })
    })

    return testDb
  } catch (error) {
    await close()
    throw error
  }
}

export async function createTestDatabase(): Promise<TestDatabase> {
  const { mode, adminUrl } = resolveMode()
  if (mode === "postgres") {
    if (!adminUrl) {
      throw new Error("CLINIC_TEST_ADMIN_URL is required in PostgreSQL mode")
    }
    return createPostgresTestDatabase(adminUrl)
  }
  return createPgliteTestDatabase()
}
