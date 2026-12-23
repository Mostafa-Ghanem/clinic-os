import type { Transaction as PGliteTransaction } from "@electric-sql/pglite"
import { PGlite, types as pgliteTypes } from "@electric-sql/pglite"
import { btree_gist } from "@electric-sql/pglite/contrib/btree_gist"
import { drizzle, type PgRemoteDatabase } from "drizzle-orm/pg-proxy"
import { Pool, types as pgTypes } from "pg"

export type DatabaseRole = "clinic_app" | "clinic_auth" | "clinic_public"
export type LocalSetting = "app.clinic_id" | "app.user_id" | "app.clinic_slug"
export type QueryResult<Row> = { rows: Row[]; rowCount: number }

export interface Transaction {
  orm: PgRemoteDatabase
  query<Row extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    params?: readonly unknown[],
  ): Promise<QueryResult<Row>>
  setRole(role: DatabaseRole): Promise<void>
  setLocal(setting: LocalSetting, value: string): Promise<void>
}

export interface Database {
  close(): Promise<void>
  transaction<T>(run: (tx: Transaction) => Promise<T>): Promise<T>
}

export type DatabaseOptions =
  | { mode: "pglite"; dataDir?: string; client?: PGlite }
  | { mode: "postgres"; url: string }

const roleSql: Record<DatabaseRole, string> = {
  clinic_app: "SET LOCAL ROLE clinic_app",
  clinic_auth: "SET LOCAL ROLE clinic_auth",
  clinic_public: "SET LOCAL ROLE clinic_public",
}

const keepTemporalText = (value: string): string => value
const temporalOids = new Set([1082, 1114, 1184])
const postgresTypeParser: typeof pgTypes.getTypeParser = (oid, format) =>
  temporalOids.has(Number(oid))
    ? keepTemporalText
    : pgTypes.getTypeParser(oid, format)

const pgliteOptions = {
  extensions: { btree_gist },
  parsers: {
    [pgliteTypes.DATE]: keepTemporalText,
    [pgliteTypes.TIMESTAMP]: keepTemporalText,
    [pgliteTypes.TIMESTAMPTZ]: keepTemporalText,
  },
}

export async function openPglite(dataDir?: string): Promise<PGlite> {
  return dataDir === undefined
    ? PGlite.create(pgliteOptions)
    : PGlite.create(dataDir, pgliteOptions)
}

function createTransaction(
  query: Transaction["query"],
  orm: PgRemoteDatabase,
): Transaction {
  return {
    orm,
    query,
    async setRole(role) {
      await query(roleSql[role])
    },
    async setLocal(setting, value) {
      await query("SELECT set_config($1, $2, true)", [setting, value])
    },
  }
}

function createPgliteProxy(
  client: PGlite | PGliteTransaction,
): PgRemoteDatabase {
  return drizzle(async (sql, params, method) => {
    if (method === "all") {
      const result = await client.query<unknown[]>(sql, params, {
        rowMode: "array",
      })
      return { rows: result.rows }
    }

    const result = await client.query<Record<string, unknown>>(sql, params, {
      rowMode: "object",
    })
    return { rows: result.rows }
  })
}

function createPgliteDatabase(client: PGlite): Database {
  return {
    async close() {
      await client.close()
    },
    async transaction(run) {
      return client.transaction(async (clientTransaction) => {
        const orm = createPgliteProxy(clientTransaction)
        const query: Transaction["query"] = async <
          Row extends Record<string, unknown> = Record<string, unknown>,
        >(
          sql: string,
          params: readonly unknown[] = [],
        ) => {
          const result = await clientTransaction.query<Row>(sql, [...params], {
            rowMode: "object",
          })
          return {
            rows: result.rows,
            rowCount:
              result.rowCount ?? result.affectedRows ?? result.rows.length,
          }
        }
        return run(createTransaction(query, orm))
      })
    },
  }
}

function createPostgresDatabase(pool: Pool): Database {
  return {
    async close() {
      await pool.end()
    },
    async transaction(run) {
      const client = await pool.connect()
      let destroyConnection = false
      let began = false
      try {
        await client.query("BEGIN")
        began = true
        const orm = drizzle(async (sql, params, method) => {
          if (method === "all") {
            const result = await client.query<unknown[]>({
              text: sql,
              values: params,
              rowMode: "array",
            })
            return { rows: result.rows }
          }
          const result = await client.query<Record<string, unknown>>({
            text: sql,
            values: params,
          })
          return { rows: result.rows }
        })
        const query: Transaction["query"] = async <
          Row extends Record<string, unknown> = Record<string, unknown>,
        >(
          sql: string,
          params: readonly unknown[] = [],
        ) => {
          const result = await client.query<Row>({
            text: sql,
            values: [...params],
          })
          return {
            rows: result.rows,
            rowCount: result.rowCount ?? result.rows.length,
          }
        }
        const result = await run(createTransaction(query, orm))
        const commitResult = await client.query("COMMIT")
        if (commitResult.command !== "COMMIT") {
          throw new Error("PostgreSQL transaction did not commit")
        }
        return result
      } catch (error) {
        if (began) {
          try {
            await client.query("ROLLBACK")
          } catch {
            destroyConnection = true
          }
        }
        throw error
      } finally {
        client.release(destroyConnection)
      }
    },
  }
}

export function createDatabase(options: DatabaseOptions): Database {
  if (options.mode === "pglite") {
    const client = options.client ?? new PGlite(options.dataDir, pgliteOptions)
    return createPgliteDatabase(client)
  }

  const pool = new Pool({
    connectionString: options.url,
    types: { getTypeParser: postgresTypeParser },
    connectionTimeoutMillis: 5_000,
    statement_timeout: 15_000,
    lock_timeout: 5_000,
    idle_in_transaction_session_timeout: 30_000,
  })
  pool.on("error", () => undefined)
  return createPostgresDatabase(pool)
}
