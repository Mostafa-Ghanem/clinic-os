// Operator-only backup and restore. Run it only while the API, SSE and jobs are
// stopped. Credentials come from environment variables, never from arguments.
import { execFile, spawn } from "node:child_process"
import { randomUUID } from "node:crypto"
import { createReadStream, createWriteStream } from "node:fs"
import { lstat, mkdir, readdir, rename, rm } from "node:fs/promises"
import { basename, dirname, join, resolve } from "node:path"
import { Readable, type Writable } from "node:stream"
import { fileURLToPath, pathToFileURL } from "node:url"
import {
  BackupAuthenticationError,
  collect,
  discard,
  openSealed,
  parseBackupKey,
  sealStream,
} from "./backup-crypto.ts"

const OBJECT_KEY_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const SQL_IDENTIFIER = /^[a-z_][a-z0-9_]*$/
const DB_NAME = /^[A-Za-z0-9_]+$/
const SHA256 = /^[0-9a-f]{64}$/
const MIGRATION_FILE = /^\d{4}_.*\.sql$/
const DUMP_NAME = "database.dump.enc"
const MANIFEST_NAME = "manifest.json.enc"
const BLOB_DIR = "blobs"
const PG_MAJOR = 16
const NOLOGIN_ROLES = ["clinic_app", "clinic_auth", "clinic_public"] as const

export type RunTool = (
  file: string,
  args: readonly string[],
  env: Readonly<Record<string, string>>,
) => Promise<string>

// Runs a tool whose output or input is a database dump. The dump only ever
// moves through a pipe, so its plaintext is never written to disk.
export type PipeTool = (
  file: string,
  args: readonly string[],
  env: Readonly<Record<string, string>>,
  io: {
    readonly fromStdout?: (stdout: Readable) => Promise<void>
    readonly toStdin?: (stdin: Writable) => Promise<void>
  },
) => Promise<void>

export interface Deps {
  readonly run: RunTool
  readonly pipe: PipeTool
  readonly newId: () => string
  readonly migrationsDir: string
}

export interface BlobEntry {
  readonly key: string
  readonly size: number
  readonly sha256: string
}

export interface Manifest {
  readonly format: "clinic-os-backup"
  readonly version: 2
  readonly createdAt: string
  readonly pgServerMajor: number
  readonly schemaRevision: string
  readonly synthetic: boolean
  readonly sourceDatabase: string
  readonly dump: {
    readonly file: string
    readonly bytes: number
    readonly sha256: string
  }
  readonly rowCounts: Readonly<Record<string, number>>
  readonly blobs: readonly BlobEntry[]
}

export interface Connection {
  readonly env: Readonly<Record<string, string>>
  readonly database: string
  readonly identity: string
}

// Splits a PostgreSQL URL into libpq environment variables, so the password never
// appears in an argument list.
export function connectionOf(url: string): Connection {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new Error("database URL is not a valid PostgreSQL URL")
  }
  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    throw new Error("database URL must use the postgres scheme")
  }
  const database = decodeURIComponent(parsed.pathname.slice(1))
  if (!DB_NAME.test(database) || parsed.hostname === "") {
    throw new Error("database URL needs a host and a plain database name")
  }
  const port = parsed.port === "" ? "5432" : parsed.port
  const env: Record<string, string> = {
    PGHOST: parsed.hostname,
    PGPORT: port,
    PGDATABASE: database,
    PGUSER: decodeURIComponent(parsed.username),
    PGPASSWORD: decodeURIComponent(parsed.password),
  }
  const sslmode = parsed.searchParams.get("sslmode")
  if (sslmode !== null) env.PGSSLMODE = sslmode
  return {
    env,
    database,
    identity: `${parsed.hostname.toLowerCase()}:${port}/${database}`,
  }
}

async function queryRows(
  deps: Deps,
  conn: Connection,
  sql: string,
): Promise<string[][]> {
  const output = await deps.run(
    "psql",
    ["-X", "-q", "-A", "-t", "-F", "\t", "-v", "ON_ERROR_STOP=1", "-c", sql],
    conn.env,
  )
  return output
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => line.split("\t"))
}

const blobName = (key: string): string => `${BLOB_DIR}/${key}`

async function regularFile(path: string, missing: string): Promise<number> {
  const entry = await lstat(path).catch(() => null)
  if (entry === null) throw new Error(missing)
  if (!entry.isFile()) throw new Error(`${missing} is not a regular file`)
  return entry.size
}

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path)
    return true
  } catch {
    return false
  }
}

async function assertBackupRole(deps: Deps, conn: Connection): Promise<void> {
  const rows = await queryRows(
    deps,
    conn,
    "SELECT rolbypassrls OR rolsuper FROM pg_roles WHERE rolname = current_user",
  )
  if (rows[0]?.[0] !== "t") {
    throw new Error(
      "backup login needs BYPASSRLS or superuser; tenant rows are hidden otherwise",
    )
  }
}

async function assertServerMajor(deps: Deps, conn: Connection): Promise<void> {
  const rows = await queryRows(deps, conn, "SHOW server_version_num")
  const major = Math.floor(Number(rows[0]?.[0] ?? 0) / 10000)
  if (major !== PG_MAJOR) {
    throw new Error(`database server must be PostgreSQL ${PG_MAJOR}`)
  }
}

async function assertClientMajor(
  deps: Deps,
  conn: Connection,
  tool: string,
): Promise<void> {
  const output = await deps.run(tool, ["--version"], conn.env)
  const match = /PostgreSQL\)\s+(\d+)\./.exec(output)
  if (Number(match?.[1] ?? 0) !== PG_MAJOR) {
    throw new Error(`${tool} must be PostgreSQL ${PG_MAJOR}`)
  }
}

async function assertCanQuarantine(
  deps: Deps,
  conn: Connection,
): Promise<void> {
  const rows = await queryRows(
    deps,
    conn,
    "SELECT d.datdba = r.oid OR r.rolsuper OR pg_has_role(current_user, d.datdba, 'MEMBER') FROM pg_database AS d CROSS JOIN pg_roles AS r WHERE d.datname = current_database() AND r.rolname = current_user",
  )
  if (rows[0]?.[0] !== "t") {
    throw new Error("restore login cannot quarantine the target database")
  }
}

async function countTables(
  deps: Deps,
  conn: Connection,
): Promise<Record<string, number>> {
  const names = await queryRows(
    deps,
    conn,
    "SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename",
  )
  const tables = names.map((row) => row[0] ?? "")
  for (const table of tables) {
    if (!SQL_IDENTIFIER.test(table)) throw new Error("unexpected table name")
  }
  if (tables.length === 0) return {}
  const sql = tables
    .map((table) => `SELECT '${table}', count(*) FROM public."${table}"`)
    .join(" UNION ALL ")
  const rows = await queryRows(deps, conn, sql)
  const counts: Record<string, number> = {}
  for (const [name, count] of rows) {
    counts[name ?? ""] = Number(count)
  }
  return counts
}

// Seals only the blobs referenced by active attachments, after checking each one.
async function collectBlobs(
  deps: Deps,
  conn: Connection,
  attachmentRoot: string,
  staging: string,
  archiveKey: Buffer,
): Promise<BlobEntry[]> {
  const rows = await queryRows(
    deps,
    conn,
    "SELECT storage_key, size FROM attachments WHERE deleted_at IS NULL ORDER BY storage_key",
  )
  const seen = new Set<string>()
  const blobs: BlobEntry[] = []
  await mkdir(join(staging, BLOB_DIR), { mode: 0o700 })
  for (const [key = "", size = ""] of rows) {
    if (!OBJECT_KEY_PATTERN.test(key)) {
      throw new Error("attachment storage key is not a UUIDv7")
    }
    if (seen.has(key)) continue
    seen.add(key)
    const source = join(attachmentRoot, key)
    const actual = await regularFile(
      source,
      "referenced attachment blob is missing",
    )
    if (actual !== Number(size)) {
      throw new Error("referenced attachment blob size does not match its row")
    }
    const digest = await sealStream(
      createReadStream(source),
      join(staging, BLOB_DIR, key),
      archiveKey,
      blobName(key),
    )
    if (digest.bytes !== actual) {
      throw new Error("attachment blob changed during the backup")
    }
    blobs.push({ key, size: digest.bytes, sha256: digest.sha256 })
  }
  return blobs
}

export interface BackupOptions {
  readonly outDir: string
  readonly quiesced: boolean
  readonly synthetic: boolean
  readonly sourceUrl: string
  readonly attachmentRoot: string
  // Held outside the archive. It is never logged, stored or passed to a tool.
  readonly key: Buffer
}

export async function runBackup(
  options: BackupOptions,
  deps: Deps,
): Promise<Manifest> {
  if (!options.quiesced) {
    throw new Error(
      "backup needs --quiesced after the API, SSE and jobs are stopped",
    )
  }
  const conn = connectionOf(options.sourceUrl)
  const out = resolve(options.outDir)
  if (await exists(out))
    throw new Error("backup output directory must not exist")
  // Staging sits beside the output so the final rename stays on one filesystem.
  const staging = join(dirname(out), `${basename(out)}.staging-${deps.newId()}`)
  await mkdir(staging, { mode: 0o700 })
  try {
    await assertBackupRole(deps, conn)
    await assertServerMajor(deps, conn)
    await assertClientMajor(deps, conn, "pg_dump")
    const blobs = await collectBlobs(
      deps,
      conn,
      resolve(options.attachmentRoot),
      staging,
      options.key,
    )
    const rowCounts = await countTables(deps, conn)
    let dump = { bytes: 0, sha256: "" }
    await deps.pipe(
      "pg_dump",
      ["--format=custom", "--no-owner", "--serializable-deferrable"],
      conn.env,
      {
        fromStdout: async (stdout) => {
          dump = await sealStream(
            stdout,
            join(staging, DUMP_NAME),
            options.key,
            DUMP_NAME,
          )
        },
      },
    )
    if (dump.bytes === 0) throw new Error("pg_dump produced no data")
    const manifest: Manifest = {
      format: "clinic-os-backup",
      version: 2,
      createdAt: new Date().toISOString(),
      pgServerMajor: PG_MAJOR,
      schemaRevision: await latestMigration(deps.migrationsDir),
      synthetic: options.synthetic,
      sourceDatabase: conn.database,
      dump: { file: DUMP_NAME, bytes: dump.bytes, sha256: dump.sha256 },
      rowCounts,
      blobs,
    }
    await sealStream(
      Readable.from([Buffer.from(JSON.stringify(manifest), "utf8")]),
      join(staging, MANIFEST_NAME),
      options.key,
      MANIFEST_NAME,
    )
    await rename(staging, out)
    return manifest
  } catch (error) {
    await rm(staging, { recursive: true, force: true })
    throw error
  }
}

async function latestMigration(dir: string): Promise<string> {
  const files = (await readdir(dir))
    .filter((name) => MIGRATION_FILE.test(name))
    .sort()
  const last = files.at(-1)
  if (last === undefined)
    throw new Error("no migrations found for the schema revision")
  return last.replace(/\.sql$/, "")
}

function isManifest(value: unknown): value is Manifest {
  if (typeof value !== "object" || value === null) return false
  const m = value as Record<string, unknown>
  return (
    m.format === "clinic-os-backup" &&
    m.version === 2 &&
    typeof m.createdAt === "string" &&
    typeof m.schemaRevision === "string" &&
    m.pgServerMajor === PG_MAJOR &&
    typeof m.sourceDatabase === "string" &&
    typeof m.synthetic === "boolean" &&
    typeof m.dump === "object" &&
    m.dump !== null &&
    typeof m.rowCounts === "object" &&
    m.rowCounts !== null &&
    Array.isArray(m.blobs)
  )
}

// Every file is authenticated in full before the restore target is touched.
export async function verifyArchive(
  from: string,
  key: Buffer,
): Promise<Manifest> {
  const manifestPath = join(from, MANIFEST_NAME)
  await regularFile(manifestPath, "backup manifest is missing")
  const plain = collect()
  try {
    await openSealed(manifestPath, key, MANIFEST_NAME, plain.sink)
  } catch {
    throw new Error("backup manifest failed authentication; check the key")
  }
  const raw: unknown = JSON.parse(plain.text())
  if (!isManifest(raw))
    throw new Error("backup manifest is not a valid clinic-os backup")
  const manifest = raw
  if (manifest.dump.file !== DUMP_NAME)
    throw new Error("manifest names an unexpected dump file")
  const dumpPath = join(from, DUMP_NAME)
  await regularFile(dumpPath, "backup dump is missing")
  const dump = await openSealed(dumpPath, key, DUMP_NAME, discard())
  if (
    dump.sha256 !== manifest.dump.sha256 ||
    dump.bytes !== manifest.dump.bytes
  ) {
    throw new Error("backup dump digest does not match the manifest")
  }
  const keys = new Set<string>()
  for (const blob of manifest.blobs) {
    if (!OBJECT_KEY_PATTERN.test(blob.key) || !SHA256.test(blob.sha256)) {
      throw new Error("manifest lists an invalid blob entry")
    }
    if (keys.has(blob.key)) throw new Error("manifest lists a blob twice")
    keys.add(blob.key)
    const path = join(from, BLOB_DIR, blob.key)
    await regularFile(path, "backup blob is missing")
    const digest = await openSealed(path, key, blobName(blob.key), discard())
    if (digest.bytes !== blob.size || digest.sha256 !== blob.sha256) {
      throw new Error("backup blob digest does not match the manifest")
    }
  }
  return manifest
}

export interface RestoreOptions {
  readonly fromDir: string
  readonly targetUrl: string
  readonly targetRoot: string
  readonly sourceUrl?: string | undefined
  readonly synthetic: boolean
  // Real records need the source database name typed out by the operator.
  readonly confirmRealRestore?: string | undefined
  readonly key: Buffer
}

// A restore brings back every credential that was live at backup time, even if
// it was revoked since. Sessions go; one-time tokens stay as closed history.
// The same roles and the same refusal as migration 0000. Roles belong to the
// whole cluster, so a looser one would also block migrating another database.
export const PREPARE_ROLES = `DO $$ DECLARE r text; BEGIN
  FOREACH r IN ARRAY ARRAY[${NOLOGIN_ROLES.map((role) => `'${role}'`).join(", ")}] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('CREATE ROLE %I NOLOGIN NOINHERIT NOSUPERUSER NOCREATEROLE NOCREATEDB NOREPLICATION NOBYPASSRLS', r);
    ELSIF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r AND (rolcanlogin OR rolinherit OR rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls)) THEN
      RAISE EXCEPTION 'Existing role % has incompatible privilege flags', r;
    END IF;
  END LOOP;
END $$`

export const INVALIDATE_CREDENTIALS = [
  "DELETE FROM public.sessions",
  "DELETE FROM public.verifications",
  "UPDATE public.staff_invitations SET revoked_at = greatest(now(), created_at) WHERE used_at IS NULL AND revoked_at IS NULL",
  "UPDATE public.staff_password_resets SET revoked_at = greatest(now(), created_at) WHERE consumed_at IS NULL AND revoked_at IS NULL",
  "UPDATE public.booking_manage_tokens SET used_at = greatest(now(), created_at) WHERE used_at IS NULL",
  "UPDATE public.booking_phone_challenges SET expires_at = created_at + interval '1 microsecond' WHERE consumed_at IS NULL",
  "UPDATE public.previsit_forms SET status = 'revoked' WHERE status = 'issued'",
  // Offer links are derived from the auth secret, not stored, so a restored
  // pending offer would answer an old link. Close it and requeue the patient.
  "UPDATE public.waitlist_offers SET status = 'withdrawn' WHERE status = 'pending'",
  "UPDATE public.waitlist_entries SET status = 'waiting' WHERE status = 'offered'",
].join("; ")

export const LIVE_CREDENTIALS = `SELECT
  (SELECT count(*) FROM public.sessions)
  + (SELECT count(*) FROM public.verifications)
  + (SELECT count(*) FROM public.staff_invitations WHERE used_at IS NULL AND revoked_at IS NULL)
  + (SELECT count(*) FROM public.staff_password_resets WHERE consumed_at IS NULL AND revoked_at IS NULL)
  + (SELECT count(*) FROM public.booking_manage_tokens WHERE used_at IS NULL)
  + (SELECT count(*) FROM public.booking_phone_challenges WHERE consumed_at IS NULL AND expires_at > now())
  + (SELECT count(*) FROM public.previsit_forms WHERE status = 'issued')
  + (SELECT count(*) FROM public.waitlist_offers WHERE status = 'pending')`

async function invalidateCredentials(
  deps: Deps,
  conn: Connection,
): Promise<void> {
  await queryRows(deps, conn, INVALIDATE_CREDENTIALS)
  const live = await queryRows(deps, conn, LIVE_CREDENTIALS)
  if (live[0]?.[0] !== "0") {
    throw new Error("restored sessions or one-time tokens are still valid")
  }
}

async function revokeConnect(deps: Deps, conn: Connection): Promise<void> {
  if (!DB_NAME.test(conn.database)) return
  await queryRows(
    deps,
    conn,
    `REVOKE CONNECT ON DATABASE "${conn.database}" FROM PUBLIC`,
  )
}

export async function runRestore(
  options: RestoreOptions,
  deps: Deps,
): Promise<void> {
  if (options.synthetic === (options.confirmRealRestore !== undefined)) {
    throw new Error(
      "restore needs either --synthetic or --confirm-real-restore <source database>",
    )
  }
  const from = resolve(options.fromDir)
  const manifest = await verifyArchive(from, options.key)
  if (options.synthetic !== manifest.synthetic) {
    throw new Error(
      manifest.synthetic
        ? "restore archive is a synthetic fixture, not real records"
        : "restore archive is not marked as a synthetic fixture",
    )
  }
  if (
    !manifest.synthetic &&
    options.confirmRealRestore !== manifest.sourceDatabase
  ) {
    throw new Error("confirmation does not name the archive's source database")
  }
  const target = connectionOf(options.targetUrl)
  if (target.database === manifest.sourceDatabase) {
    throw new Error("restore target must not be the source database")
  }
  if (
    options.sourceUrl !== undefined &&
    connectionOf(options.sourceUrl).identity === target.identity
  ) {
    throw new Error("restore target must not be the source database")
  }
  const root = resolve(options.targetRoot)
  if (await exists(root))
    throw new Error("restore target directory must not exist")
  await assertServerMajor(deps, target)
  await assertClientMajor(deps, target, "pg_restore")
  await assertCanQuarantine(deps, target)
  const populated = await queryRows(
    deps,
    target,
    "SELECT count(*) FROM pg_tables WHERE schemaname = 'public'",
  )
  if (populated[0]?.[0] !== "0")
    throw new Error("restore target database must be empty")

  await queryRows(deps, target, PREPARE_ROLES)
  try {
    await deps.pipe(
      "pg_restore",
      ["--no-owner", "--exit-on-error", `--dbname=${target.database}`],
      target.env,
      {
        toStdin: async (stdin) => {
          await openSealed(join(from, DUMP_NAME), options.key, DUMP_NAME, stdin)
        },
      },
    )
    const counts = await countTables(deps, target)
    const expected = JSON.stringify(sortKeys(manifest.rowCounts))
    if (JSON.stringify(sortKeys(counts)) !== expected) {
      throw new Error("restored row counts do not match the manifest")
    }
    const refs = await queryRows(
      deps,
      target,
      "SELECT storage_key, size FROM attachments WHERE deleted_at IS NULL ORDER BY storage_key",
    )
    const wanted = manifest.blobs
      .map((blob) => `${blob.key}:${blob.size}`)
      .sort()
    const got = refs.map(([key = "", size = ""]) => `${key}:${size}`).sort()
    if (JSON.stringify(wanted) !== JSON.stringify(got)) {
      throw new Error(
        "restored attachment references do not match the manifest",
      )
    }
    await invalidateCredentials(deps, target)
    await mkdir(root, { mode: 0o700 })
    for (const blob of manifest.blobs) {
      const digest = await openSealed(
        join(from, BLOB_DIR, blob.key),
        options.key,
        blobName(blob.key),
        createWriteStream(join(root, blob.key), { flags: "wx", mode: 0o600 }),
      )
      if (digest.sha256 !== blob.sha256)
        throw new Error("restored blob digest does not match")
    }
  } catch (error) {
    // Partial restores stay unreachable until an operator reviews them.
    try {
      await revokeConnect(deps, target)
    } catch (quarantineError) {
      throw new Error("restore failed and target quarantine failed", {
        cause: new AggregateError([error, quarantineError]),
      })
    }
    throw error
  }
}

function sortKeys(
  record: Readonly<Record<string, number>>,
): Record<string, number> {
  return Object.fromEntries(
    Object.entries(record).sort(([a], [b]) => a.localeCompare(b)),
  )
}

export type Command =
  | { readonly kind: "help" }
  | {
      readonly kind: "backup"
      readonly outDir: string
      readonly quiesced: boolean
      readonly synthetic: boolean
    }
  | {
      readonly kind: "restore"
      readonly fromDir: string
      readonly targetRoot: string
      readonly synthetic: boolean
      readonly confirmRealRestore?: string
    }
  | { readonly kind: "verify"; readonly fromDir: string }

const USAGE = `Usage:
  clinic-backup backup --out <new-dir> --quiesced [--synthetic]
    env: CLINIC_BACKUP_DATABASE_URL (BYPASSRLS login), CLINIC_ATTACHMENT_ROOT
  clinic-backup verify --from <archive-dir>
  clinic-backup restore --from <archive-dir> --target-root <new-dir>
      (--synthetic | --confirm-real-restore <source database>)
    env: CLINIC_RESTORE_DATABASE_URL (empty database), optional CLINIC_BACKUP_DATABASE_URL
Every command needs CLINIC_BACKUP_KEY: 32 random bytes in base64. Keep the key
apart from the archives; without it an archive cannot be read by anyone.
Run only while the API, SSE and jobs are stopped. Restored files are sensitive.
`

// Each subcommand accepts a fixed set of options. Anything else is an error.
export function parseArgs(argv: readonly string[]): Command {
  const [subcommand, ...rest] = argv
  if (
    subcommand === undefined ||
    subcommand === "--help" ||
    subcommand === "help"
  ) {
    return { kind: "help" }
  }
  const options = new Map<string, string | true>()
  const flagsFor: Record<
    string,
    { value: readonly string[]; bool: readonly string[] }
  > = {
    backup: { value: ["--out"], bool: ["--quiesced", "--synthetic"] },
    verify: { value: ["--from"], bool: [] },
    restore: {
      value: ["--from", "--target-root", "--confirm-real-restore"],
      bool: ["--synthetic"],
    },
  }
  const allowed = flagsFor[subcommand]
  if (allowed === undefined) throw new Error(`unknown command: ${subcommand}`)
  for (let index = 0; index < rest.length; index += 1) {
    const flag = rest[index] ?? ""
    if (allowed.bool.includes(flag)) {
      options.set(flag, true)
    } else if (allowed.value.includes(flag)) {
      const value = rest[index + 1]
      if (value === undefined || value.startsWith("--"))
        throw new Error(`${flag} needs a value`)
      options.set(flag, value)
      index += 1
    } else {
      throw new Error(`unknown option for ${subcommand}`)
    }
  }
  if (subcommand === "backup") {
    const outDir = options.get("--out")
    if (typeof outDir !== "string") throw new Error("backup needs --out")
    return {
      kind: "backup",
      outDir,
      quiesced: options.get("--quiesced") === true,
      synthetic: options.get("--synthetic") === true,
    }
  }
  const fromDir = options.get("--from")
  if (subcommand === "verify") {
    if (typeof fromDir !== "string") throw new Error("verify needs --from")
    return { kind: "verify", fromDir }
  }
  const targetRoot = options.get("--target-root")
  const confirmRealRestore = options.get("--confirm-real-restore")
  if (typeof fromDir !== "string" || typeof targetRoot !== "string") {
    throw new Error("restore needs --from and --target-root")
  }
  return {
    kind: "restore",
    fromDir,
    targetRoot,
    synthetic: options.get("--synthetic") === true,
    ...(typeof confirmRealRestore === "string" ? { confirmRealRestore } : {}),
  }
}

export const usage = (): string => USAGE

// Tools get their own connection settings and none of this app's secrets.
function toolEnv(env: Readonly<Record<string, string>>): NodeJS.ProcessEnv {
  const inherited = Object.entries(process.env).filter(
    ([name]) => !name.toUpperCase().startsWith("CLINIC_"),
  )
  return { ...Object.fromEntries(inherited), ...env }
}

export const pipeTool: PipeTool = async (file, args, env, io) => {
  const child = spawn(file, [...args], {
    env: toolEnv(env),
    stdio: [
      io.toStdin === undefined ? "ignore" : "pipe",
      io.fromStdout === undefined ? "ignore" : "pipe",
      "ignore",
    ],
    windowsHide: true,
  })
  const exited = new Promise<void>((resolveExit, rejectExit) => {
    // The message names the tool only, never arguments, env or tool output.
    child.once("error", () => rejectExit(new Error(`${file} failed`)))
    child.once("close", (code) => {
      if (code === 0) resolveExit()
      else rejectExit(new Error(`${file} failed`))
    })
  })
  const streams: Promise<void>[] = []
  if (io.fromStdout !== undefined && child.stdout !== null)
    streams.push(io.fromStdout(child.stdout))
  if (io.toStdin !== undefined && child.stdin !== null)
    streams.push(io.toStdin(child.stdin))
  const [exit, ...moved] = await Promise.allSettled([
    exited,
    ...streams.map((stream) =>
      stream.catch((error: unknown) => {
        child.kill()
        throw error
      }),
    ),
  ])
  // A tool that dies also breaks its pipe, so its own failure comes first. A
  // failed authentication is the exception: there the tool was stopped by us.
  const failures = [exit, ...moved].flatMap((result) =>
    result.status === "rejected" ? [result.reason as unknown] : [],
  )
  const cause =
    failures.find((reason) => reason instanceof BackupAuthenticationError) ??
    failures[0]
  if (cause !== undefined) throw cause
}

export const runTool: RunTool = (file, args, env) =>
  new Promise((resolveRun, rejectRun) => {
    execFile(
      file,
      [...args],
      {
        env: toolEnv(env),
        maxBuffer: 64 * 1024 * 1024,
        windowsHide: true,
      },
      (error, stdout) => {
        // The message names the tool and exit status only, never arguments or env.
        if (error) rejectRun(new Error(`${file} failed`))
        else resolveRun(stdout)
      },
    )
  })

export function defaultDeps(): Deps {
  return {
    run: runTool,
    pipe: pipeTool,
    newId: () => randomUUID(),
    migrationsDir: fileURLToPath(
      new URL("../packages/db/drizzle/", import.meta.url),
    ),
  }
}

function optionalEnv(name: string): string | undefined {
  const value = process.env[name]?.trim()
  return value === undefined || value === "" ? undefined : value
}

function requireEnv(name: string): string {
  const value = process.env[name]?.trim()
  if (value === undefined || value === "")
    throw new Error(`${name} is required`)
  return value
}

export async function main(argv: readonly string[]): Promise<string> {
  const command = parseArgs(argv)
  if (command.kind === "help") return usage()
  const key = parseBackupKey(requireEnv("CLINIC_BACKUP_KEY"))
  if (command.kind === "verify") {
    const manifest = await verifyArchive(resolve(command.fromDir), key)
    return `archive verified: source ${manifest.sourceDatabase}, created ${manifest.createdAt}, schema ${manifest.schemaRevision}, ${manifest.synthetic ? "synthetic" : "real records"}`
  }
  if (command.kind === "backup") {
    const manifest = await runBackup(
      {
        outDir: command.outDir,
        quiesced: command.quiesced,
        synthetic: command.synthetic,
        sourceUrl: requireEnv("CLINIC_BACKUP_DATABASE_URL"),
        attachmentRoot: requireEnv("CLINIC_ATTACHMENT_ROOT"),
        key,
      },
      defaultDeps(),
    )
    return `backup written: ${Object.keys(manifest.rowCounts).length} tables, ${manifest.blobs.length} blobs`
  }
  const sourceUrl = optionalEnv("CLINIC_BACKUP_DATABASE_URL")
  await runRestore(
    {
      fromDir: command.fromDir,
      targetUrl: requireEnv("CLINIC_RESTORE_DATABASE_URL"),
      targetRoot: command.targetRoot,
      ...(sourceUrl ? { sourceUrl } : {}),
      synthetic: command.synthetic,
      ...(command.confirmRealRestore === undefined
        ? {}
        : { confirmRealRestore: command.confirmRealRestore }),
      key,
    },
    defaultDeps(),
  )
  return "restore verified; restored sessions and one-time tokens are invalid"
}

if (
  process.argv[1] !== undefined &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url
) {
  main(process.argv.slice(2))
    .then((message) => console.log(message))
    .catch((error: unknown) => {
      console.error(error instanceof Error ? error.message : "backup failed")
      process.exitCode = 1
    })
}
