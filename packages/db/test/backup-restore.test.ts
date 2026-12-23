import { randomBytes } from "node:crypto"
import { existsSync } from "node:fs"
import {
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Pool } from "pg"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import {
  defaultDeps,
  INVALIDATE_CREDENTIALS,
  LIVE_CREDENTIALS,
  type Manifest,
  PREPARE_ROLES,
  runBackup,
  runRestore,
  verifyArchive,
} from "../../../scripts/clinic-backup.ts"
import { openPglite } from "../src/db.ts"
import { runMigrations } from "../src/migrate.ts"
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
const KEY = randomBytes(32)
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

const seededId = (n: number) =>
  `0196f0a0-0000-7000-8000-${String(n).padStart(12, "0")}`

// One live credential of every kind, plus used ones that must stay as history.
async function seedCredentials(admin: TestDatabase["admin"]): Promise<void> {
  const [user, branch, provider, service, visit] = [1, 2, 3, 4, 5].map(seededId)
  const rows: [string, unknown[]][] = [
    [
      "INSERT INTO users (id, name, email) VALUES ($1, 'Synthetic Owner', 'restore-owner@example.test')",
      [user],
    ],
    [
      "INSERT INTO memberships (id, clinic_id, user_id, role) VALUES ($1, $2, $3, 'owner')",
      [seededId(6), CLINIC_A, user],
    ],
    [
      "INSERT INTO branches (id, clinic_id, name) VALUES ($1, $2, 'Synthetic')",
      [branch, CLINIC_A],
    ],
    [
      "INSERT INTO providers (id, clinic_id, user_id, display_name) VALUES ($1, $2, $3, 'Synthetic')",
      [provider, CLINIC_A, user],
    ],
    [
      "INSERT INTO services (id, clinic_id, name_ar, kind, duration_min, price_piastres) VALUES ($1, $2, 'كشف', 'consultation', 30, 10000)",
      [service, CLINIC_A],
    ],
    [
      `INSERT INTO appointments (id, clinic_id, patient_id, provider_id, service_id, branch_id, starts_at, ends_at, status, source, booking_code)
       VALUES ($1, $2, $3, $4, $5, $6, now() + interval '2 days', now() + interval '2 days 30 minutes', 'confirmed', 'online', 'RSTR12345678')`,
      [visit, CLINIC_A, PATIENT_A, provider, service, branch],
    ],
    [
      "INSERT INTO sessions (id, user_id, token, expires_at) VALUES ($1, $2, 'synthetic-session', now() + interval '7 days')",
      [seededId(7), user],
    ],
    [
      "INSERT INTO verifications (id, identifier, value, expires_at) VALUES ($1, 'synthetic', 'synthetic', now() + interval '1 day')",
      [seededId(8)],
    ],
  ]
  // One open pre-visit link and one unanswered waiting-list offer.
  rows.push(
    [
      `INSERT INTO previsit_forms (id, clinic_id, appointment_id, patient_id, token_digest, expires_at, created_by)
       VALUES ($1, $2, $3, $4, $5, now() + interval '1 day', $6)`,
      [seededId(50), CLINIC_A, visit, PATIENT_A, randomBytes(32), user],
    ],
    [
      `INSERT INTO waitlist_entries (id, clinic_id, patient_id, provider_id, branch_id, service_id, date_from, date_to, status, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, current_date, current_date + 7, 'offered', $7)`,
      [seededId(51), CLINIC_A, PATIENT_A, provider, branch, service, user],
    ],
    [
      `INSERT INTO waitlist_offers (id, clinic_id, entry_id, provider_id, branch_id, starts_at, expires_at, next_send_at)
       VALUES ($1, $2, $3, $4, $5, now() + interval '3 days', now() + interval '2 hours', now())`,
      [seededId(52), CLINIC_A, seededId(51), provider, branch],
    ],
  )
  for (const [index, used] of [false, true].entries()) {
    const at = used ? "now()" : "NULL"
    rows.push(
      [
        `INSERT INTO staff_invitations (id, clinic_id, invited_by, email, role, token_digest, expires_at, used_at)
         VALUES ($1, $2, $3, 'invitee@example.test', 'nurse', $4, now() + interval '7 days', ${at})`,
        [seededId(10 + index), CLINIC_A, user, randomBytes(32)],
      ],
      [
        `INSERT INTO staff_password_resets (id, clinic_id, user_id, issued_by, token_digest, created_at, expires_at, consumed_at)
         VALUES ($1, $2, $3, $3, $4, now(), now() + interval '1 day', ${at})`,
        [seededId(20 + index), CLINIC_A, user, randomBytes(32)],
      ],
      [
        `INSERT INTO booking_manage_tokens (id, clinic_id, appointment_id, token_digest, expires_at, used_at)
         VALUES ($1, $2, $3, $4, now() + interval '1 day', ${at})`,
        [seededId(30 + index), CLINIC_A, visit, randomBytes(32)],
      ],
      [
        `INSERT INTO booking_phone_challenges (id, clinic_id, phone_e164, secret_digest, expires_at, verified_at, consumed_at)
         VALUES ($1, $2, $3, $4, now() + interval '1 day', ${at}, ${at})`,
        [
          seededId(40 + index),
          CLINIC_A,
          `+20101234567${index}`,
          randomBytes(32),
        ],
      ],
    )
  }
  for (const [sql, params] of rows) await admin.query(sql, params)
}

async function expectClosedCredentials(pool: Pool): Promise<void> {
  const { rows } = await pool.query<Record<string, string>>(
    `SELECT
       (SELECT count(*) FROM sessions) AS sessions,
       (SELECT count(*) FROM verifications) AS verifications,
       (SELECT count(*) FROM staff_invitations WHERE used_at IS NULL AND revoked_at IS NULL) AS invitations,
       (SELECT count(*) FROM staff_password_resets WHERE consumed_at IS NULL AND revoked_at IS NULL) AS resets,
       (SELECT count(*) FROM booking_manage_tokens WHERE used_at IS NULL) AS manage_tokens,
       (SELECT count(*) FROM booking_phone_challenges WHERE consumed_at IS NULL AND expires_at > now()) AS challenges,
       (SELECT count(*) FROM staff_invitations) AS invitation_history,
       (SELECT count(*) FROM booking_manage_tokens) AS token_history`,
  )
  expect(rows[0]).toEqual({
    sessions: "0",
    verifications: "0",
    invitations: "0",
    resets: "0",
    manage_tokens: "0",
    challenges: "0",
    invitation_history: "2",
    token_history: "2",
  })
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

describe("roles created by a restore", () => {
  it("lets another new database in the cluster be migrated afterwards", async () => {
    const client = await openPglite()
    try {
      await client.exec(PREPARE_ROLES)
      await client.exec(PREPARE_ROLES)
      await runMigrations({ mode: "pglite", client })
      const { rows } = await client.query("SELECT to_regclass('clinics') AS t")
      expect(rows).toEqual([{ t: "clinics" }])
    } finally {
      await client.close()
    }
  })

  it("refuses to restore beside a role with extra privileges", async () => {
    const client = await openPglite()
    try {
      await client.exec("CREATE ROLE clinic_app NOLOGIN INHERIT")
      await expect(client.exec(PREPARE_ROLES)).rejects.toThrow(
        /incompatible privilege flags/,
      )
    } finally {
      await client.close()
    }
  })
})

describe("credentials after a restore", () => {
  let testDb: TestDatabase
  beforeAll(async () => {
    testDb = await createTestDatabase()
  })
  afterAll(async () => testDb?.close())

  it("closes every live session and one-time token and keeps used ones", async () => {
    await testDb.admin.query(
      "INSERT INTO clinics (id, name, slug) VALUES ($1, 'Synthetic Clinic A', 'synthetic-a')",
      [CLINIC_A],
    )
    await testDb.admin.query(
      `INSERT INTO patients (id, clinic_id, full_name, full_name_normalized, sex)
       VALUES ($1, $2, 'Synthetic Patient A', 'synthetic patient a', 'female')`,
      [PATIENT_A, CLINIC_A],
    )
    await seedCredentials(testDb.admin)
    const live = async () => {
      const { rows } = await testDb.admin.query(LIVE_CREDENTIALS)
      return Number(Object.values(rows[0] ?? {})[0])
    }
    expect(await live()).toBe(8)
    for (const statement of INVALIDATE_CREDENTIALS.split("; ")) {
      await testDb.admin.query(statement)
    }
    expect(await live()).toBe(0)
    const kept = await testDb.admin.query(
      "SELECT 1 FROM staff_invitations WHERE used_at IS NOT NULL AND revoked_at IS NULL",
    )
    expect(kept.rows).toHaveLength(1)
    const closed = await testDb.admin.query(
      `SELECT (SELECT status FROM previsit_forms) AS form,
              (SELECT status FROM waitlist_offers) AS offer,
              (SELECT status FROM waitlist_entries) AS entry`,
    )
    expect(closed.rows[0]).toEqual({
      form: "revoked",
      offer: "withdrawn",
      entry: "waiting",
    })
  })

  it("covers every table that stores a token or a secret digest", async () => {
    const { rows } = await testDb.admin.query<{ table_name: string }>(
      `SELECT DISTINCT table_name FROM information_schema.columns
       WHERE table_schema = 'public'
         AND (column_name IN ('token', 'token_digest', 'secret_digest'))
       ORDER BY table_name`,
    )
    expect(rows.length).toBeGreaterThanOrEqual(5)
    for (const { table_name } of rows) {
      expect(INVALIDATE_CREDENTIALS).toContain(`public.${table_name}`)
    }
  })
})

describe.skipIf(!postgresMode)(
  "backup and restore against PostgreSQL 16",
  () => {
    const suffix = randomBytes(10).toString("hex")
    const backupRole = `clinic_backup_${suffix}`
    const plainRole = `clinic_plain_${suffix}`
    const restoreDb = `clinic_restore_${suffix}`
    const realRestoreDb = `clinic_real_restore_${suffix}`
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
      // One row in each M3 table, in both clinics, so restore has data to keep.
      for (const [clinic, patient, n] of [
        [CLINIC_A, PATIENT_A, "a"],
        [CLINIC_B, PATIENT_B, "b"],
      ] as const) {
        const row = (i: number) =>
          `0196f0a0-0000-7000-8000-0000000${n}0${i}0${i}`
        await testDb.admin.query(
          "INSERT INTO users (id, name, email) VALUES ($1, 'Synthetic', $2)",
          [row(1), `restore-${n}@example.test`],
        )
        await testDb.admin.query(
          "INSERT INTO memberships (id, clinic_id, user_id, role) VALUES ($1, $2, $3, 'owner')",
          [row(2), clinic, row(1)],
        )
        await testDb.admin.query(
          "INSERT INTO branches (id, clinic_id, name) VALUES ($1, $2, 'Main')",
          [row(3), clinic],
        )
        await testDb.admin.query(
          "INSERT INTO providers (id, clinic_id, user_id, display_name) VALUES ($1, $2, $3, 'Dr')",
          [row(4), clinic, row(1)],
        )
        await testDb.admin.query(
          "INSERT INTO services (id, clinic_id, name_ar, kind, duration_min, price_piastres) VALUES ($1, $2, 'متابعة', 'consultation', 30, 10000)",
          [row(5), clinic],
        )
        await testDb.admin.query(
          `INSERT INTO appointments (id, clinic_id, patient_id, provider_id, service_id, branch_id, starts_at, ends_at, status, source, booking_code)
           VALUES ($1, $2, $3, $4, $5, $6, '2030-02-03T08:00:00Z', '2030-02-03T08:30:00Z', 'booked', 'phone', $7)`,
          [
            row(6),
            clinic,
            patient,
            row(4),
            row(5),
            row(3),
            `REST0000000${n.toUpperCase()}`,
          ],
        )
        await testDb.admin.query(
          `INSERT INTO previsit_forms (id, clinic_id, appointment_id, patient_id, token_digest, expires_at, created_by, status, answers, submitted_at)
           VALUES ($1, $2, $3, $4, $5, '2030-02-03T08:00:00Z', $6, 'submitted', '{"details":{},"medical":{"complaint":"synthetic"}}', now())`,
          [row(7), clinic, row(6), patient, randomBytes(32), row(1)],
        )
        await testDb.admin.query(
          `INSERT INTO waitlist_entries (id, clinic_id, patient_id, provider_id, branch_id, service_id, date_from, date_to, status, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, '2030-02-01', '2030-02-05', 'offered', $7)`,
          [row(8), clinic, patient, row(4), row(3), row(5), row(1)],
        )
        await testDb.admin.query(
          `INSERT INTO waitlist_offers (id, clinic_id, entry_id, provider_id, branch_id, starts_at, expires_at, next_send_at)
           VALUES ($1, $2, $3, $4, $5, '2030-02-04T08:00:00Z', '2030-02-04T07:00:00Z', now())`,
          [row(9), clinic, row(8), row(4), row(3)],
        )
      }

      await seedCredentials(testDb.admin)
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
      await testDb.admin.query(`CREATE DATABASE ${realRestoreDb}`)
    })

    afterAll(async () => {
      if (testDb !== undefined) {
        for (const name of [restoreDb, realRestoreDb]) {
          await testDb.admin.query(
            `DROP DATABASE IF EXISTS ${name} WITH (FORCE)`,
          )
        }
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
          key: KEY,
        },
        defaultDeps(),
      )
      // Forced row-level security hides nothing from this login: all three rows count.
      expect(manifest.rowCounts.attachments).toBe(3)
      expect(manifest.rowCounts.clinics).toBeGreaterThanOrEqual(2)
      expect(manifest.rowCounts.callback_events).toBe(0)
      expect(manifest.rowCounts.booking_phone_matches).toBe(0)
      expect(manifest.rowCounts.previsit_forms).toBe(3)
      expect(manifest.rowCounts.waitlist_entries).toBe(3)
      expect(manifest.rowCounts.waitlist_offers).toBe(3)
      expect(manifest.pgServerMajor).toBe(16)
      expect(manifest.blobs.map((blob) => blob.key).sort()).toEqual(
        [BLOB_A, BLOB_B].sort(),
      )
      expect(existsSync(join(backupDir, "blobs", BLOB_DELETED))).toBe(false)
      await expect(verifyArchive(backupDir, KEY)).resolves.toMatchObject({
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
            key: KEY,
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
              key: KEY,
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
      const path = join(copy, "blobs", BLOB_A)
      const bytes = await readFile(path)
      bytes[60] = (bytes[60] ?? 0) ^ 1
      await writeFile(path, bytes)
      await expect(verifyArchive(copy, KEY)).rejects.toThrow(
        "failed authentication",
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
          key: KEY,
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
        // Rows, policies and grants all survive: each clinic reads only its own.
        for (const table of [
          "previsit_forms",
          "waitlist_entries",
          "waitlist_offers",
        ]) {
          for (const clinic of [CLINIC_A, CLINIC_B]) {
            const client = await pool.connect()
            try {
              await client.query("BEGIN")
              await client.query("SET LOCAL ROLE clinic_app")
              await client.query(
                "SELECT set_config('app.clinic_id', $1, true)",
                [clinic],
              )
              const seen = await client.query<{ clinic_id: string }>(
                `SELECT clinic_id FROM public.${table}`,
              )
              // Clinic A also holds the credential seed's open rows.
              expect(seen.rows).toEqual(
                Array(clinic === CLINIC_A ? 2 : 1).fill({ clinic_id: clinic }),
              )
            } finally {
              await client.query("ROLLBACK")
              client.release()
            }
          }
        }
        const restoredAnswers = await pool.query<{ complaint: string }>(
          "SELECT answers->'medical'->>'complaint' AS complaint FROM previsit_forms WHERE answers IS NOT NULL",
        )
        expect(restoredAnswers.rows).toEqual([
          { complaint: "synthetic" },
          { complaint: "synthetic" },
        ])
        const active = await pool.query<{ count: string }>(
          "SELECT count(*)::text AS count FROM attachments WHERE deleted_at IS NULL",
        )
        expect(active.rows[0]?.count).toBe("2")
        await expectClosedCredentials(pool)
        const open = await pool.query(
          `SELECT 1 FROM previsit_forms WHERE status = 'issued'
           UNION ALL SELECT 1 FROM waitlist_offers WHERE status <> 'withdrawn'
           UNION ALL SELECT 1 FROM waitlist_entries WHERE status <> 'waiting'`,
        )
        expect(open.rows).toEqual([])
      } finally {
        await pool.end()
      }
    })

    it("backs up real records encrypted and restores them after an explicit confirmation", async () => {
      const from = join(tmp, "backup-real")
      const root = join(tmp, "restored-real")
      await runBackup(
        {
          outDir: from,
          quiesced: true,
          synthetic: false,
          sourceUrl: backupUrl(),
          attachmentRoot,
          key: KEY,
        },
        defaultDeps(),
      )
      for (const name of (await readdir(from)).filter((n) => n !== "blobs")) {
        const stored = await readFile(join(from, name))
        expect(stored.includes("PGDMP")).toBe(false)
        expect(stored.includes("synthetic-session")).toBe(false)
      }
      const restore = (confirmRealRestore: string) =>
        runRestore(
          {
            fromDir: from,
            targetUrl: urlFor(base, realRestoreDb),
            targetRoot: root,
            sourceUrl: backupUrl(),
            synthetic: false,
            confirmRealRestore,
            key: KEY,
          },
          defaultDeps(),
        )
      await expect(restore("yes")).rejects.toThrow("does not name the archive")
      await restore(sourceDb)
      expect(await readFile(join(root, BLOB_B), "utf8")).toBe(PDF_FIXTURE)
      const pool = new Pool({ connectionString: urlFor(base, realRestoreDb) })
      try {
        await expectClosedCredentials(pool)
        const patients = await pool.query<{ full_name: string }>(
          "SELECT full_name FROM patients ORDER BY full_name",
        )
        expect(patients.rows.map((row) => row.full_name)).toEqual([
          "Synthetic Patient A",
          "Synthetic Patient B",
        ])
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
            key: KEY,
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
            key: KEY,
          },
          defaultDeps(),
        ),
      ).rejects.toThrow("must not be the source database")
    })
  },
)
