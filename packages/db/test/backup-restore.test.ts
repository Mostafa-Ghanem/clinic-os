import { randomBytes } from "node:crypto"
import { existsSync } from "node:fs"
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Pool } from "pg"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import {
  defaultDeps,
  type Manifest,
  runBackup,
  runRestore,
  verifyArchive,
} from "../../../scripts/clinic-backup.ts"
import { createTestDatabase, type TestDatabase } from "./database.ts"

// Runs only where PostgreSQL 16 is available (CI). Locally it is skipped.
const postgresMode = process.env.CLINIC_DB_MODE === "postgres"
if (!postgresMode) {
  console.info(
    "backup-restore: PostgreSQL integration skipped. Set CLINIC_DB_MODE=postgres and CLINIC_TEST_ADMIN_URL, with pg_dump, pg_restore and psql 16 on PATH, to run it.",
  )
}

const CLINIC_A = "0196f0a0-0000-7000-8000-0000000000a1"
const CLINIC_B = "0196f0a0-0000-7000-8000-0000000000b1"
const PATIENT_A = "0196f0a0-0000-7000-8000-0000000000a2"
const PATIENT_B = "0196f0a0-0000-7000-8000-0000000000b2"
const BLOB_A = "0196f0a0-0000-7000-8000-0000000000a3"
const BLOB_B = "0196f0a0-0000-7000-8000-0000000000b3"
const BLOB_DELETED = "0196f0a0-0000-7000-8000-0000000000d4"
const BLOB_MISSING = "0196f0a0-0000-7000-8000-0000000000e5"
// One synthetic PDF fixture, shared by every blob.
const PDF_FIXTURE = "%PDF-1.4\nsynthetic fixture, no patient data\n"

function adminUrl(): string {
  const value = process.env.CLINIC_TEST_ADMIN_URL?.trim()
  if (value === undefined || value === "") {
    throw new Error(
      "CLINIC_TEST_ADMIN_URL is required for the backup integration test",
    )
  }
  return value
}

// Builds a URL for another database, optionally with another login.
function urlFor(
  base: string,
  database: string,
  login?: { readonly name: string; readonly password: string },
): string {
  const next = new URL(base)
  next.pathname = `/${database}`
  if (login !== undefined) {
    next.username = login.name
    next.password = login.password
  }
  return next.toString()
}

describe.skipIf(!postgresMode)(
  "backup and restore against PostgreSQL 16",
  () => {
    const suffix = randomBytes(10).toString("hex")
    const backupRole = `clinic_backup_${suffix}`
    const plainRole = `clinic_plain_${suffix}`
    const restoreDb = `clinic_restore_${suffix}`
    const backupPassword = randomBytes(20).toString("hex")
    const plainPassword = randomBytes(20).toString("hex")

    let testDb: TestDatabase | undefined
    let tmp = ""
    let base = ""
    let sourceDb = ""
    let attachmentRoot = ""
    let backupDir = ""
    const createdRoles: string[] = []

    beforeAll(async () => {
      base = adminUrl()
      tmp = await mkdtemp(join(tmpdir(), "clinic-restore-it-"))
      attachmentRoot = join(tmp, "attachments")
      backupDir = join(tmp, "backup")
      await mkdir(attachmentRoot)
      testDb = await createTestDatabase()
      const current = await testDb.admin.query<{ name: string }>(
        "SELECT current_database() AS name",
      )
      sourceDb = String(current.rows[0]?.name)

      // Synthetic clinics A and B. The soft-deleted attachment has no blob on
      // disk, which proves the backup never asks for deleted files.
      await testDb.admin.query(
        `INSERT INTO clinics (id, name, slug) VALUES
       ($1, 'Synthetic Clinic A', 'synthetic-a'),
       ($2, 'Synthetic Clinic B', 'synthetic-b')`,
        [CLINIC_A, CLINIC_B],
      )
      await testDb.admin.query(
        `INSERT INTO patients (id, clinic_id, full_name, full_name_normalized, sex) VALUES
       ($1, $2, 'Synthetic Patient A', 'synthetic patient a', 'female'),
       ($3, $4, 'Synthetic Patient B', 'synthetic patient b', 'male')`,
        [PATIENT_A, CLINIC_A, PATIENT_B, CLINIC_B],
      )
      const size = String(Buffer.byteLength(PDF_FIXTURE))
      await testDb.admin.query(
        `INSERT INTO attachments (id, clinic_id, patient_id, kind, storage_key, mime, size) VALUES
       ($1, $2, $3, 'lab', $4, 'application/pdf', $5),
       ($6, $7, $8, 'consent', $9, 'application/pdf', $5)`,
        [
          BLOB_A,
          CLINIC_A,
          PATIENT_A,
          BLOB_A,
          size,
          BLOB_B,
          CLINIC_B,
          PATIENT_B,
          BLOB_B,
        ],
      )
      await testDb.admin.query(
        `INSERT INTO attachments (id, clinic_id, patient_id, kind, storage_key, mime, size, deleted_at)
       VALUES ($1, $2, $3, 'other', $4, 'application/pdf', $5, now())`,
        [BLOB_DELETED, CLINIC_A, PATIENT_A, BLOB_DELETED, size],
      )
      await writeFile(join(attachmentRoot, BLOB_A), PDF_FIXTURE)
      await writeFile(join(attachmentRoot, BLOB_B), PDF_FIXTURE)

      // Login roles are created separately from the runtime roles under test.
      await testDb.admin.query(
        `CREATE ROLE ${backupRole} LOGIN BYPASSRLS PASSWORD '${backupPassword}'`,
      )
      createdRoles.push(backupRole)
      await testDb.admin.query(
        `CREATE ROLE ${plainRole} LOGIN NOBYPASSRLS PASSWORD '${plainPassword}'`,
      )
      createdRoles.push(plainRole)
      for (const role of [backupRole, plainRole]) {
        for (const schema of ["public", "drizzle"]) {
          await testDb.admin.query(`GRANT USAGE ON SCHEMA ${schema} TO ${role}`)
          await testDb.admin.query(
            `GRANT SELECT ON ALL TABLES IN SCHEMA ${schema} TO ${role}`,
          )
          await testDb.admin.query(
            `GRANT SELECT ON ALL SEQUENCES IN SCHEMA ${schema} TO ${role}`,
          )
        }
      }
      await testDb.admin.query(`CREATE DATABASE ${restoreDb}`)
    })

    afterAll(async () => {
      if (testDb !== undefined) {
        await testDb.admin.query(
          `DROP DATABASE IF EXISTS ${restoreDb} WITH (FORCE)`,
        )
        for (const role of createdRoles) {
          await testDb.admin.query(`DROP OWNED BY ${role}`)
          await testDb.admin.query(`DROP ROLE IF EXISTS ${role}`)
        }
        await testDb.close()
      }
      if (tmp !== "") await rm(tmp, { recursive: true, force: true })
    })

    const backupUrl = () =>
      urlFor(base, sourceDb, { name: backupRole, password: backupPassword })

    it("backs up with a BYPASSRLS login, copies only active blobs and verifies", async () => {
      const manifest: Manifest = await runBackup(
        {
          outDir: backupDir,
          quiesced: true,
          synthetic: true,
          sourceUrl: backupUrl(),
          attachmentRoot,
        },
        defaultDeps(),
      )
      // Forced row-level security hides nothing from this login: all three rows count.
      expect(manifest.rowCounts.attachments).toBe(3)
      expect(manifest.rowCounts.clinics).toBeGreaterThanOrEqual(2)
      expect(manifest.rowCounts.callback_events).toBe(0)
      expect(manifest.rowCounts.booking_phone_matches).toBe(0)
      expect(manifest.pgServerMajor).toBe(16)
      expect(manifest.blobs.map((blob) => blob.key).sort()).toEqual(
        [BLOB_A, BLOB_B].sort(),
      )
      expect(existsSync(join(backupDir, "blobs", BLOB_DELETED))).toBe(false)
      await expect(verifyArchive(backupDir)).resolves.toMatchObject({
        synthetic: true,
      })
    })

    it("refuses a login without BYPASSRLS and writes no archive", async () => {
      const out = join(tmp, "backup-plain")
      await expect(
        runBackup(
          {
            outDir: out,
            quiesced: true,
            synthetic: true,
            sourceUrl: urlFor(base, sourceDb, {
              name: plainRole,
              password: plainPassword,
            }),
            attachmentRoot,
          },
          defaultDeps(),
        ),
      ).rejects.toThrow("BYPASSRLS or superuser")
      expect(existsSync(out)).toBe(false)
    })

    it("aborts when an active attachment's blob is missing", async () => {
      await testDb?.admin.query(
        `INSERT INTO attachments (id, clinic_id, patient_id, kind, storage_key, mime, size)
       VALUES ($1, $2, $3, 'lab', $4, 'application/pdf', 8)`,
        [BLOB_MISSING, CLINIC_A, PATIENT_A, BLOB_MISSING],
      )
      try {
        await expect(
          runBackup(
            {
              outDir: join(tmp, "backup-missing"),
              quiesced: true,
              synthetic: true,
              sourceUrl: backupUrl(),
              attachmentRoot,
            },
            defaultDeps(),
          ),
        ).rejects.toThrow("referenced attachment blob is missing")
      } finally {
        await testDb?.admin.query("DELETE FROM attachments WHERE id = $1", [
          BLOB_MISSING,
        ])
      }
    })

    it("detects a blob changed after the archive was written", async () => {
      const copy = join(tmp, "backup-tampered")
      await cp(backupDir, copy, { recursive: true })
      await writeFile(join(copy, "blobs", BLOB_A), "%PDF-changed\n")
      await expect(verifyArchive(copy)).rejects.toThrow(
        "blob digest does not match",
      )
    })

    it("restores into an empty database and a new private directory, then checks the result", async () => {
      const root = join(tmp, "restored")
      await runRestore(
        {
          fromDir: backupDir,
          targetUrl: urlFor(base, restoreDb),
          targetRoot: root,
          sourceUrl: backupUrl(),
          synthetic: true,
        },
        defaultDeps(),
      )
      expect(await readFile(join(root, BLOB_A), "utf8")).toBe(PDF_FIXTURE)

      const pool = new Pool({ connectionString: urlFor(base, restoreDb) })
      try {
        const flags = await pool.query<{ rls: boolean; forced: boolean }>(
          "SELECT relrowsecurity AS rls, relforcerowsecurity AS forced FROM pg_class WHERE oid = 'public.attachments'::regclass",
        )
        expect(flags.rows[0]).toEqual({ rls: true, forced: true })
        for (const table of [
          "public.callback_events",
          "public.booking_phone_matches",
          "public.previsit_forms",
          "public.waitlist_entries",
          "public.waitlist_offers",
        ]) {
          const tableFlags = await pool.query<{
            rls: boolean
            forced: boolean
          }>(
            "SELECT relrowsecurity AS rls, relforcerowsecurity AS forced FROM pg_class WHERE oid = $1::regclass",
            [table],
          )
          expect(tableFlags.rows[0]).toEqual({ rls: true, forced: true })
        }
        const active = await pool.query<{ count: string }>(
          "SELECT count(*)::text AS count FROM attachments WHERE deleted_at IS NULL",
        )
        expect(active.rows[0]?.count).toBe("2")
      } finally {
        await pool.end()
      }
    })

    it("refuses a restore into a database that already has tables", async () => {
      await expect(
        runRestore(
          {
            fromDir: backupDir,
            targetUrl: urlFor(base, restoreDb),
            targetRoot: join(tmp, "restored-again"),
            sourceUrl: backupUrl(),
            synthetic: true,
          },
          defaultDeps(),
        ),
      ).rejects.toThrow("must be empty")
    })

    it("refuses a restore target that is the source database", async () => {
      await expect(
        runRestore(
          {
            fromDir: backupDir,
            targetUrl: urlFor(base, sourceDb),
            targetRoot: join(tmp, "restored-source"),
            sourceUrl: backupUrl(),
            synthetic: true,
          },
          defaultDeps(),
        ),
      ).rejects.toThrow("must not be the source database")
    })
  },
)
