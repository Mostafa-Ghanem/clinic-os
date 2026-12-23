import { existsSync, constants as fsConstants, writeFileSync } from "node:fs"
import {
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import {
  connectionOf,
  type Deps,
  type Manifest,
  parseArgs,
  type RunTool,
  runBackup,
  runRestore,
  verifyArchive,
} from "./clinic-backup.ts"

const SOURCE_URL =
  "postgres://backup_user:s3cret-synthetic@db.example.test:5432/clinic_src"
const TARGET_URL =
  "postgres://restore_user:r3st0re-synthetic@db.example.test:5432/clinic_empty"
const KEY_ONE = "0196f0a0-0000-7000-8000-000000000001"
const KEY_MISSING = "0196f0a0-0000-7000-8000-000000000002"
const PDF_BYTES = "%PDF-1.4\n"

interface Call {
  readonly file: string
  readonly args: readonly string[]
  readonly env: Readonly<Record<string, string>>
}

interface FakeOptions {
  readonly bypass?: boolean
  readonly quarantine?: boolean
  readonly attachments?: readonly (readonly [string, string])[]
  readonly targetPopulated?: number
}

interface Fake {
  readonly calls: Call[]
  readonly run: RunTool
}

// Answers the tool calls the script makes against a synthetic database.
function fakeRunner(options: FakeOptions = {}): Fake {
  const calls: Call[] = []
  const attachments = options.attachments ?? [
    [KEY_ONE, String(PDF_BYTES.length)],
  ]
  const run: RunTool = async (file, args, env) => {
    calls.push({ file, args: [...args], env })
    if (file === "pg_dump" && args[0] === "--version")
      return "pg_dump (PostgreSQL) 16.4\n"
    if (file === "pg_restore" && args[0] === "--version")
      return "pg_restore (PostgreSQL) 16.4\n"
    if (file === "pg_dump") {
      const target = args
        .find((arg) => arg.startsWith("--file="))
        ?.slice("--file=".length)
      if (target === undefined) throw new Error("pg_dump needs --file")
      writeFileSync(target, "PGDMP-synthetic")
      return ""
    }
    if (file === "pg_restore") return ""
    if (file !== "psql") throw new Error(`unexpected tool ${file}`)
    const sql = args[args.length - 1] ?? ""
    if (sql.includes("rolbypassrls"))
      return options.bypass === false ? "f\n" : "t\n"
    if (sql.includes("server_version_num")) return "160004\n"
    if (sql.includes("pg_has_role(current_user"))
      return options.quarantine === false ? "f\n" : "t\n"
    if (sql.includes("ORDER BY tablename")) return "attachments\npatients\n"
    if (sql.includes("count(*) FROM public"))
      return "attachments\t1\npatients\t2\n"
    if (sql.includes("count(*) FROM pg_tables"))
      return `${options.targetPopulated ?? 0}\n`
    if (sql.includes("storage_key, size")) {
      return attachments.map(([key, size]) => `${key}\t${size}\n`).join("")
    }
    return ""
  }
  return { calls, run }
}

function depsFor(fake: Fake, migrationsDir: string, copy = copyFile): Deps {
  return {
    run: fake.run,
    copyFile: (source, destination) =>
      copy(source, destination, fsConstants.COPYFILE_EXCL),
    newId: () => "stage1",
    migrationsDir,
  }
}

describe("clinic-backup", () => {
  let tmp: string
  let attachmentRoot: string
  let migrationsDir: string

  beforeEach(async () => {
    tmp = await mkdtemp(join(tmpdir(), "clinic-backup-test-"))
    attachmentRoot = join(tmp, "attachments")
    migrationsDir = join(tmp, "migrations")
    await mkdir(attachmentRoot)
    await mkdir(migrationsDir)
    await writeFile(join(migrationsDir, "0001_init.sql"), "-- synthetic\n")
    await writeFile(join(attachmentRoot, KEY_ONE), PDF_BYTES)
  })

  afterEach(async () => {
    await rm(tmp, { recursive: true, force: true })
  })

  const backupOptions = (outDir: string) => ({
    outDir,
    quiesced: true,
    synthetic: true,
    sourceUrl: SOURCE_URL,
    attachmentRoot,
  })

  describe("connection and arguments", () => {
    it("moves the password into env and keeps it out of the identity", () => {
      const conn = connectionOf(SOURCE_URL)
      expect(conn.env.PGPASSWORD).toBe("s3cret-synthetic")
      expect(conn.env.PGDATABASE).toBe("clinic_src")
      expect(conn.identity).toBe("db.example.test:5432/clinic_src")
      expect(conn.identity).not.toContain("s3cret")
    })

    it("rejects a non-PostgreSQL scheme and a database name that is not plain", () => {
      expect(() => connectionOf("mysql://u:p@h/db")).toThrow("postgres scheme")
      expect(() => connectionOf("postgres://u:p@h/db;drop")).toThrow(
        "plain database name",
      )
    })

    it("rejects arbitrary database flags and unknown subcommands", () => {
      expect(() =>
        parseArgs([
          "backup",
          "--out",
          "x",
          "--quiesced",
          "--enable-row-security",
        ]),
      ).toThrow("unknown option")
      expect(() =>
        parseArgs(["backup", "--out", "x", "--dbname=other"]),
      ).toThrow("unknown option")
      expect(() => parseArgs(["dump"])).toThrow("unknown command")
    })

    it("requires a value for each value option", () => {
      expect(() => parseArgs(["backup", "--out"])).toThrow("needs a value")
      expect(() =>
        parseArgs(["restore", "--from", "a", "--target-root"]),
      ).toThrow("needs a value")
    })

    it("prints usage for --help without touching a database", () => {
      expect(parseArgs(["--help"])).toEqual({ kind: "help" })
    })
  })

  describe("backup", () => {
    it("refuses to run unless the operator confirms quiescence", async () => {
      const fake = fakeRunner()
      await expect(
        runBackup(
          { ...backupOptions(join(tmp, "b")), quiesced: false },
          depsFor(fake, migrationsDir),
        ),
      ).rejects.toThrow("needs --quiesced")
      expect(fake.calls).toHaveLength(0)
    })

    it("writes a verifiable archive, keeps credentials in env and copies only referenced blobs", async () => {
      const fake = fakeRunner()
      const out = join(tmp, "backup")
      const manifest = await runBackup(
        backupOptions(out),
        depsFor(fake, migrationsDir),
      )

      expect(manifest.rowCounts).toEqual({ attachments: 1, patients: 2 })
      expect(manifest.blobs).toHaveLength(1)
      expect(manifest.blobs[0]?.key).toBe(KEY_ONE)
      expect(manifest.synthetic).toBe(true)
      expect(manifest.schemaRevision).toBe("0001_init")

      const dumpCall = fake.calls.find(
        (call) => call.file === "pg_dump" && call.args[0] !== "--version",
      )
      expect(dumpCall?.args).not.toContain("--enable-row-security")
      expect(dumpCall?.args).toContain("--no-owner")
      expect(dumpCall?.env.PGPASSWORD).toBe("s3cret-synthetic")
      for (const call of fake.calls) {
        expect(call.args.join(" ")).not.toContain("s3cret-synthetic")
      }
      expect(await readFile(join(out, "blobs", KEY_ONE), "utf8")).toBe(
        PDF_BYTES,
      )
      expect((await verifyArchive(out)).dump.file).toBe("database.dump")
      expect(existsSync(join(tmp, "backup.staging-stage1"))).toBe(false)
    })

    it("refuses a login that cannot bypass row-level security", async () => {
      const fake = fakeRunner({ bypass: false })
      const out = join(tmp, "backup")
      await expect(
        runBackup(backupOptions(out), depsFor(fake, migrationsDir)),
      ).rejects.toThrow("BYPASSRLS or superuser")
      expect(existsSync(out)).toBe(false)
      expect(await readdir(tmp)).not.toContain("backup.staging-stage1")
    })

    it("aborts when a referenced blob is missing and leaves no staging directory", async () => {
      const fake = fakeRunner({ attachments: [[KEY_MISSING, "9"]] })
      const out = join(tmp, "backup")
      await expect(
        runBackup(backupOptions(out), depsFor(fake, migrationsDir)),
      ).rejects.toThrow("referenced attachment blob is missing")
      expect(existsSync(out)).toBe(false)
      expect(existsSync(join(tmp, "backup.staging-stage1"))).toBe(false)
    })

    it("aborts when a blob size does not match its row", async () => {
      const fake = fakeRunner({ attachments: [[KEY_ONE, "999"]] })
      await expect(
        runBackup(backupOptions(join(tmp, "b")), depsFor(fake, migrationsDir)),
      ).rejects.toThrow("size does not match")
    })

    it("rejects a storage key that is not a UUIDv7", async () => {
      const fake = fakeRunner({ attachments: [["../../etc/passwd", "9"]] })
      await expect(
        runBackup(backupOptions(join(tmp, "b")), depsFor(fake, migrationsDir)),
      ).rejects.toThrow("not a UUIDv7")
    })

    it("cleans up an interrupted staging copy and never publishes the output", async () => {
      const fake = fakeRunner()
      const out = join(tmp, "backup")
      const failingCopy = async (): Promise<void> => {
        throw new Error("disk went away")
      }
      await expect(
        runBackup(
          backupOptions(out),
          depsFor(fake, migrationsDir, failingCopy),
        ),
      ).rejects.toThrow("disk went away")
      expect(existsSync(out)).toBe(false)
      expect(existsSync(join(tmp, "backup.staging-stage1"))).toBe(false)
    })

    it("refuses an existing output directory", async () => {
      await mkdir(join(tmp, "backup"))
      const fake = fakeRunner()
      await expect(
        runBackup(
          backupOptions(join(tmp, "backup")),
          depsFor(fake, migrationsDir),
        ),
      ).rejects.toThrow("must not exist")
    })
  })

  describe("verification", () => {
    async function archive(): Promise<{ out: string; manifest: Manifest }> {
      const out = join(tmp, "backup")
      const manifest = await runBackup(
        backupOptions(out),
        depsFor(fakeRunner(), migrationsDir),
      )
      return { out, manifest }
    }

    it("rejects a dump whose bytes changed after the manifest was written", async () => {
      const { out } = await archive()
      await writeFile(join(out, "database.dump"), "tampered")
      await expect(verifyArchive(out)).rejects.toThrow(
        "dump digest does not match",
      )
    })

    it("rejects a blob whose bytes changed after the manifest was written", async () => {
      const { out } = await archive()
      await writeFile(join(out, "blobs", KEY_ONE), "%PDF-XXXX\n")
      await expect(verifyArchive(out)).rejects.toThrow(
        "blob digest does not match",
      )
    })

    it("rejects a manifest entry with a bad key", async () => {
      const { out, manifest } = await archive()
      const tampered = {
        ...manifest,
        blobs: [{ ...manifest.blobs[0], key: "../escape" }],
      }
      await writeFile(join(out, "manifest.json"), JSON.stringify(tampered))
      await expect(verifyArchive(out)).rejects.toThrow("invalid blob entry")
    })

    it("rejects an archive with a missing required file", async () => {
      const { out } = await archive()
      await rm(join(out, "database.dump"))
      await expect(verifyArchive(out)).rejects.toThrow("backup dump is missing")
      await rm(join(out, "manifest.json"))
      await expect(verifyArchive(out)).rejects.toThrow("manifest is missing")
    })
  })

  describe("restore", () => {
    async function archive(): Promise<string> {
      const out = join(tmp, "backup")
      await runBackup(backupOptions(out), depsFor(fakeRunner(), migrationsDir))
      return out
    }

    it("refuses to restore anything but a synthetic fixture", async () => {
      const from = await archive()
      await expect(
        runRestore(
          {
            fromDir: from,
            targetUrl: TARGET_URL,
            targetRoot: join(tmp, "r"),
            synthetic: false,
          },
          depsFor(fakeRunner(), migrationsDir),
        ),
      ).rejects.toThrow("limited to synthetic fixtures")
    })

    it("rejects an archive not marked synthetic before touching the target", async () => {
      const from = await archive()
      const manifestPath = join(from, "manifest.json")
      const manifest = JSON.parse(
        await readFile(manifestPath, "utf8"),
      ) as Manifest
      await writeFile(
        manifestPath,
        JSON.stringify({ ...manifest, synthetic: false }),
      )
      const fake = fakeRunner()
      await expect(
        runRestore(
          {
            fromDir: from,
            targetUrl: TARGET_URL,
            targetRoot: join(tmp, "r"),
            synthetic: true,
          },
          depsFor(fake, migrationsDir),
        ),
      ).rejects.toThrow("not marked as a synthetic fixture")
      expect(fake.calls).toHaveLength(0)
    })

    it("refuses a target that is the source database", async () => {
      const from = await archive()
      const sameName =
        "postgres://restore_user:x@other.example.test:5432/clinic_src"
      await expect(
        runRestore(
          {
            fromDir: from,
            targetUrl: sameName,
            targetRoot: join(tmp, "r"),
            synthetic: true,
          },
          depsFor(fakeRunner(), migrationsDir),
        ),
      ).rejects.toThrow("must not be the source database")
    })

    it("refuses a target database that already has tables", async () => {
      const from = await archive()
      const fake = fakeRunner({ targetPopulated: 3 })
      await expect(
        runRestore(
          {
            fromDir: from,
            targetUrl: TARGET_URL,
            targetRoot: join(tmp, "r"),
            synthetic: true,
          },
          depsFor(fake, migrationsDir),
        ),
      ).rejects.toThrow("must be empty")
      expect(
        fake.calls.some(
          (call) => call.file === "pg_restore" && call.args[0] !== "--version",
        ),
      ).toBe(false)
    })

    it("requires permission to quarantine the restore target before restore", async () => {
      const from = await archive()
      const fake = fakeRunner({ quarantine: false })
      await expect(
        runRestore(
          {
            fromDir: from,
            targetUrl: TARGET_URL,
            targetRoot: join(tmp, "r"),
            synthetic: true,
          },
          depsFor(fake, migrationsDir),
        ),
      ).rejects.toThrow("cannot quarantine the target database")
      expect(
        fake.calls.some(
          (call) => call.file === "pg_restore" && call.args[0] !== "--version",
        ),
      ).toBe(false)
    })

    it("refuses an existing restore directory", async () => {
      const from = await archive()
      await mkdir(join(tmp, "r"))
      await expect(
        runRestore(
          {
            fromDir: from,
            targetUrl: TARGET_URL,
            targetRoot: join(tmp, "r"),
            synthetic: true,
          },
          depsFor(fakeRunner(), migrationsDir),
        ),
      ).rejects.toThrow("must not exist")
    })

    it("restores into an empty target and a new private directory with checked blobs", async () => {
      const from = await archive()
      const fake = fakeRunner()
      const root = join(tmp, "restored")
      await runRestore(
        {
          fromDir: from,
          targetUrl: TARGET_URL,
          targetRoot: root,
          synthetic: true,
        },
        depsFor(fake, migrationsDir),
      )
      const restore = fake.calls.find(
        (call) => call.file === "pg_restore" && call.args[0] !== "--version",
      )
      expect(restore?.args).toEqual([
        "--no-owner",
        "--exit-on-error",
        "--dbname=clinic_empty",
        join(from, "database.dump"),
      ])
      expect(restore?.args).not.toContain("--enable-row-security")
      expect(await readFile(join(root, KEY_ONE), "utf8")).toBe(PDF_BYTES)
    })

    it("reports a row-count mismatch after restore", async () => {
      const from = await archive()
      const manifestPath = join(from, "manifest.json")
      const manifest = JSON.parse(
        await readFile(manifestPath, "utf8"),
      ) as Manifest
      await writeFile(
        manifestPath,
        JSON.stringify({
          ...manifest,
          rowCounts: { attachments: 1, patients: 99 },
        }),
      )
      await expect(
        runRestore(
          {
            fromDir: from,
            targetUrl: TARGET_URL,
            targetRoot: join(tmp, "r"),
            synthetic: true,
          },
          depsFor(fakeRunner(), migrationsDir),
        ),
      ).rejects.toThrow("row counts do not match")
    })
  })
})
