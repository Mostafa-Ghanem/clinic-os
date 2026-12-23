import { randomBytes } from "node:crypto"
import { existsSync } from "node:fs"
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
import { Readable } from "node:stream"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import {
  collect,
  openSealed,
  parseBackupKey,
  sealStream,
} from "./backup-crypto.ts"
import {
  connectionOf,
  type Deps,
  type Manifest,
  type PipeTool,
  parseArgs,
  pipeTool,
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
const DUMP_BYTES = "PGDMP-synthetic"
const KEY = randomBytes(32)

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
  readonly dumpFails?: boolean
  readonly liveCredentials?: number
}

interface Fake {
  readonly calls: Call[]
  readonly run: RunTool
  readonly pipe: PipeTool
  readonly restored: () => string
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
    if (file !== "psql") throw new Error(`unexpected tool ${file}`)
    const sql = args[args.length - 1] ?? ""
    if (sql.includes("rolbypassrls"))
      return options.bypass === false ? "f\n" : "t\n"
    if (sql.includes("server_version_num")) return "160004\n"
    if (sql.includes("pg_has_role(current_user"))
      return options.quarantine === false ? "f\n" : "t\n"
    if (sql.includes("+ (SELECT count(*) FROM public.verifications)"))
      return `${options.liveCredentials ?? 0}\n`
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
  let restored = ""
  const pipe: PipeTool = async (file, args, env, io) => {
    calls.push({ file, args: [...args], env })
    if (file === "pg_dump") {
      await io.fromStdout?.(Readable.from([Buffer.from(DUMP_BYTES)]))
      if (options.dumpFails === true) throw new Error("pg_dump failed")
      return
    }
    const input = collect()
    await io.toStdin?.(input.sink)
    restored = input.text()
  }
  return { calls, run, pipe, restored: () => restored }
}

function depsFor(fake: Fake, migrationsDir: string): Deps {
  return {
    run: fake.run,
    pipe: fake.pipe,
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
    key: KEY,
  })

  // Rewrites the manifest the way only a holder of the key could.
  const resealManifest = async (
    from: string,
    change: (manifest: Manifest) => unknown,
    key = KEY,
  ) => {
    const path = join(from, "manifest.json.enc")
    const plain = collect()
    await openSealed(path, KEY, "manifest.json.enc", plain.sink)
    const next = change(JSON.parse(plain.text()) as Manifest)
    await rm(path)
    await sealStream(
      Readable.from([Buffer.from(JSON.stringify(next))]),
      path,
      key,
      "manifest.json.enc",
    )
  }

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
      expect((await verifyArchive(out, KEY)).dump.file).toBe(
        "database.dump.enc",
      )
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

    it("cleans up an interrupted staging directory and never publishes the output", async () => {
      const fake = fakeRunner({ dumpFails: true })
      const out = join(tmp, "backup")
      await expect(
        runBackup(backupOptions(out), depsFor(fake, migrationsDir)),
      ).rejects.toThrow("pg_dump failed")
      expect(existsSync(out)).toBe(false)
      expect(existsSync(join(tmp, "backup.staging-stage1"))).toBe(false)
    })

    it("writes nothing readable without the key and never passes the key on", async () => {
      const fake = fakeRunner()
      const out = join(tmp, "backup")
      await runBackup(backupOptions(out), depsFor(fake, migrationsDir))
      const files = [
        "manifest.json.enc",
        "database.dump.enc",
        join("blobs", KEY_ONE),
      ]
      const stored = Buffer.concat(
        await Promise.all(files.map((file) => readFile(join(out, file)))),
      )
      for (const plain of [DUMP_BYTES, PDF_BYTES, "clinic_src", "patients"]) {
        expect(stored.includes(plain)).toBe(false)
      }
      expect(stored.includes(KEY)).toBe(false)
      const seen = JSON.stringify(fake.calls)
      expect(seen).not.toContain(KEY.toString("base64"))
      expect(seen).not.toContain(KEY.toString("hex"))
      expect((await readdir(out)).sort()).toEqual([
        "blobs",
        "database.dump.enc",
        "manifest.json.enc",
      ])
    })

    it("accepts only a random 32-byte key and never echoes it", () => {
      expect(parseBackupKey(KEY.toString("base64"))).toEqual(KEY)
      const short = randomBytes(16).toString("base64")
      const flat = Buffer.alloc(32, 7).toString("base64")
      for (const bad of [undefined, "", "not-a-key", short, flat]) {
        let message = ""
        try {
          parseBackupKey(bad)
        } catch (error) {
          message = String(error)
        }
        expect(message).toContain("CLINIC_BACKUP_KEY")
        if (bad) expect(message).not.toContain(bad)
      }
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
    async function archive(): Promise<{ out: string }> {
      const out = join(tmp, "backup")
      await runBackup(backupOptions(out), depsFor(fakeRunner(), migrationsDir))
      return { out }
    }

    const flipByte = async (path: string, offset: number) => {
      const bytes = await readFile(path)
      const at = offset < 0 ? bytes.length + offset : offset
      bytes[at] = (bytes[at] ?? 0) ^ 1
      await writeFile(path, bytes)
    }

    it("rejects any changed, cut or unencrypted file", async () => {
      const { out } = await archive()
      const files = [
        "manifest.json.enc",
        "database.dump.enc",
        join("blobs", KEY_ONE),
      ]
      for (const file of files) {
        const path = join(out, file)
        const original = await readFile(path)
        // Salt, nonce, first body byte and authentication tag.
        for (const offset of [8, 40, 52, -1]) {
          await flipByte(path, offset)
          await expect(verifyArchive(out, KEY)).rejects.toThrow(
            "failed authentication",
          )
          await writeFile(path, original)
        }
        await writeFile(path, original.subarray(0, -1))
        await expect(verifyArchive(out, KEY)).rejects.toThrow(
          "failed authentication",
        )
        await writeFile(path, "plain text")
        await expect(verifyArchive(out, KEY)).rejects.toThrow(
          "failed authentication",
        )
        await writeFile(path, original)
      }
      await expect(verifyArchive(out, KEY)).resolves.toMatchObject({
        version: 2,
      })
    })

    it("rejects an archive opened with another key", async () => {
      const { out } = await archive()
      await expect(verifyArchive(out, randomBytes(32))).rejects.toThrow(
        "failed authentication; check the key",
      )
    })

    it("rejects a forged manifest, and files swapped from another archive", async () => {
      const { out } = await archive()
      const other = join(tmp, "backup-other")
      await writeFile(join(attachmentRoot, KEY_ONE), "%PDF-9.9\n")
      await runBackup(
        backupOptions(other),
        depsFor(fakeRunner(), migrationsDir),
      )

      const blob = join("blobs", KEY_ONE)
      const original = await readFile(join(out, blob))
      await copyFile(join(other, blob), join(out, blob))
      await expect(verifyArchive(out, KEY)).rejects.toThrow(
        "blob digest does not match",
      )
      await writeFile(join(out, blob), original)

      // The same bytes under another name in the archive do not open either.
      await copyFile(join(out, blob), join(out, "database.dump.enc"))
      await expect(verifyArchive(out, KEY)).rejects.toThrow(
        "failed authentication",
      )
      await resealManifest(out, (manifest) => manifest, randomBytes(32))
      await expect(verifyArchive(out, KEY)).rejects.toThrow(
        "manifest failed authentication",
      )
    })

    it("rejects a manifest entry with a bad key", async () => {
      const { out } = await archive()
      await resealManifest(out, (manifest) => ({
        ...manifest,
        blobs: [{ ...manifest.blobs[0], key: "../escape" }],
      }))
      await expect(verifyArchive(out, KEY)).rejects.toThrow(
        "invalid blob entry",
      )
    })

    it("rejects an archive with a missing required file", async () => {
      const { out } = await archive()
      await rm(join(out, "database.dump.enc"))
      await expect(verifyArchive(out, KEY)).rejects.toThrow(
        "backup dump is missing",
      )
      await rm(join(out, "manifest.json.enc"))
      await expect(verifyArchive(out, KEY)).rejects.toThrow(
        "manifest is missing",
      )
    })
  })

  describe("tool pipes", () => {
    const node = process.execPath
    const secretName = "CLINIC_BACKUP_KEY"

    it("moves data both ways and keeps app secrets out of the tool", async () => {
      process.env[secretName] = "synthetic-parent-value"
      try {
        const output = collect()
        await pipeTool(
          node,
          [
            "-e",
            "process.stdin.pipe(process.stdout); process.stdout.write(String(process.env.CLINIC_BACKUP_KEY) + process.env.PGHOST + ':')",
          ],
          { PGHOST: "synthetic-host" },
          {
            toStdin: async (stdin) => {
              stdin.end("payload")
            },
            fromStdout: async (stdout) => {
              for await (const chunk of stdout) output.sink.write(chunk)
            },
          },
        )
        expect(output.text()).toBe("undefinedsynthetic-host:payload")
      } finally {
        delete process.env[secretName]
      }
    })

    it("reports a failing tool by name, and a failing stream by its own error", async () => {
      await expect(
        pipeTool(node, ["-e", "process.exit(3)"], {}, {}),
      ).rejects.toThrow(`${node} failed`)
      const path = join(tmp, "sealed")
      await sealStream(
        Readable.from([randomBytes(300_000)]),
        path,
        KEY,
        "sealed",
      )
      await expect(
        pipeTool(
          node,
          ["-e", "process.stdin.resume()"],
          {},
          {
            toStdin: async (stdin) => {
              await openSealed(path, randomBytes(32), "sealed", stdin)
            },
          },
        ),
      ).rejects.toThrow("failed authentication")
    })
  })

  describe("restore", () => {
    async function archive(): Promise<string> {
      const out = join(tmp, "backup")
      await runBackup(backupOptions(out), depsFor(fakeRunner(), migrationsDir))
      return out
    }

    it("refuses a restore that names neither mode", async () => {
      const from = await archive()
      await expect(
        runRestore(
          {
            fromDir: from,
            targetUrl: TARGET_URL,
            targetRoot: join(tmp, "r"),
            synthetic: false,
            key: KEY,
          },
          depsFor(fakeRunner(), migrationsDir),
        ),
      ).rejects.toThrow("needs either --synthetic")
    })

    it("rejects an archive not marked synthetic before touching the target", async () => {
      const from = await archive()
      await resealManifest(from, (manifest) => ({
        ...manifest,
        synthetic: false,
      }))
      const fake = fakeRunner()
      await expect(
        runRestore(
          {
            fromDir: from,
            targetUrl: TARGET_URL,
            targetRoot: join(tmp, "r"),
            synthetic: true,
            key: KEY,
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
            key: KEY,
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
            key: KEY,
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
            key: KEY,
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
            key: KEY,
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
          key: KEY,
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
      ])
      expect(fake.restored()).toBe(DUMP_BYTES)
      expect(restore?.args).not.toContain("--enable-row-security")
      expect(await readFile(join(root, KEY_ONE), "utf8")).toBe(PDF_BYTES)
    })

    it("restores real records only with the source database named, and closes credentials", async () => {
      const from = join(tmp, "real")
      await runBackup(
        { ...backupOptions(from), synthetic: false },
        depsFor(fakeRunner(), migrationsDir),
      )
      const restore = (
        fake: Fake,
        mode: { synthetic: boolean; confirmRealRestore?: string },
      ) =>
        runRestore(
          {
            fromDir: from,
            targetUrl: TARGET_URL,
            targetRoot: join(tmp, "real-files"),
            key: KEY,
            ...mode,
          },
          depsFor(fake, migrationsDir),
        )
      const refused = fakeRunner()
      await expect(restore(refused, { synthetic: true })).rejects.toThrow(
        "not marked as a synthetic fixture",
      )
      await expect(
        restore(refused, { synthetic: false, confirmRealRestore: "yes" }),
      ).rejects.toThrow("does not name the archive's source database")
      await expect(
        restore(refused, { synthetic: true, confirmRealRestore: "clinic_src" }),
      ).rejects.toThrow("needs either --synthetic")
      expect(refused.calls).toHaveLength(0)

      const fake = fakeRunner()
      await restore(fake, {
        synthetic: false,
        confirmRealRestore: "clinic_src",
      })
      const order = fake.calls.map((call) =>
        call.file === "pg_restore" ? "restore" : (call.args.at(-1) ?? ""),
      )
      const closed = order.findIndex((sql) =>
        sql.includes("DELETE FROM public.sessions"),
      )
      expect(closed).toBeGreaterThan(order.lastIndexOf("restore"))
      for (const table of [
        "verifications",
        "staff_invitations",
        "staff_password_resets",
        "booking_manage_tokens",
        "booking_phone_challenges",
      ]) {
        expect(order[closed]).toContain(`public.${table}`)
      }
    })

    it("quarantines the target when restored credentials are still valid", async () => {
      const from = await archive()
      const fake = fakeRunner({ liveCredentials: 1 })
      await expect(
        runRestore(
          {
            fromDir: from,
            targetUrl: TARGET_URL,
            targetRoot: join(tmp, "r"),
            synthetic: true,
            key: KEY,
          },
          depsFor(fake, migrationsDir),
        ),
      ).rejects.toThrow("still valid")
      expect(fake.calls.at(-1)?.args.at(-1)).toContain("REVOKE CONNECT")
    })

    it("reports a row-count mismatch after restore", async () => {
      const from = await archive()
      await resealManifest(from, (manifest) => ({
        ...manifest,
        rowCounts: { attachments: 1, patients: 99 },
      }))
      await expect(
        runRestore(
          {
            fromDir: from,
            targetUrl: TARGET_URL,
            targetRoot: join(tmp, "r"),
            synthetic: true,
            key: KEY,
          },
          depsFor(fakeRunner(), migrationsDir),
        ),
      ).rejects.toThrow("row counts do not match")
    })
  })
})
