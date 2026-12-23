import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createDatabase, openPglite } from "@clinic-os/db/db"
import { runMigrations } from "@clinic-os/db/migrate"
import { cairoDate } from "@clinic-os/shared/free-slots"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { withTenant } from "../lib/tenancy.ts"
import { createAppointmentsService } from "../modules/appointments/service.ts"
import { registerOwner } from "../modules/auth/owner.ts"
import {
  assertLocalTarget,
  runDemoSeed,
  type SeedOutcome,
  SeedRefusal,
} from "./seed.ts"

const ENV = {
  CLINIC_AUTH_SECRET: "synthetic-demo-seed-secret-with-32-chars",
  NODE_ENV: "development",
} as const
const FIXED_NOW = new Date("2026-12-24T10:00:00.000Z")
const SETUP_TIMEOUT = 900_000
const DAY_MS = 86_400_000

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "clinic-demo-seed-"))
  dirs.push(dir)
  return dir
}

async function queryRows<Row>(dataDir: string, sql: string): Promise<Row[]> {
  const client = await openPglite(dataDir)
  try {
    const result = await client.query<Row>(sql)
    return result.rows
  } finally {
    await client.close()
  }
}

async function countRows(dataDir: string, sql: string): Promise<number> {
  const client = await openPglite(dataDir)
  try {
    const result = await client.query<{ n: number }>(sql)
    return Number(result.rows[0]?.n ?? 0)
  } finally {
    await client.close()
  }
}

describe("assertLocalTarget", () => {
  const base = { dataDir: "C:/synthetic/demo-pg", env: ENV } as const

  it("accepts a local folder with a local origin and a long auth secret", () => {
    const target = assertLocalTarget(base)
    expect(target.origin).toBe("http://127.0.0.1:5173")
    expect(target.dataDir.length).toBeGreaterThan(0)
  })

  it.each([
    ["production", { ...base, env: { ...ENV, NODE_ENV: "production" } }],
    ["postgres mode", { ...base, env: { ...ENV, CLINIC_DB_MODE: "postgres" } }],
    [
      "a database URL",
      {
        ...base,
        env: {
          ...ENV,
          CLINIC_DATABASE_URL: "postgres://u:p@db.example.test/clinic",
        },
      },
    ],
    [
      "a URL as the folder",
      { ...base, dataDir: "postgres://db.example.test/clinic" },
    ],
    ["a missing folder", { ...base, dataDir: undefined }],
    [
      "an https origin",
      {
        ...base,
        env: { ...ENV, CLINIC_ORIGIN: "https://clinic.example.test" },
      },
    ],
    [
      "a short auth secret",
      { ...base, env: { ...ENV, CLINIC_AUTH_SECRET: "short" } },
    ],
  ])("refuses %s", (_label, input) => {
    expect(() => assertLocalTarget(input)).toThrow(SeedRefusal)
  })
})

describe("runDemoSeed", () => {
  let dataDir = ""
  let first: SeedOutcome | undefined

  beforeAll(async () => {
    dataDir = await tempDir()
    first = await runDemoSeed({
      dataDir,
      env: ENV,
      now: () => new Date(FIXED_NOW),
    })
  }, SETUP_TIMEOUT)

  afterAll(async () => {
    await Promise.all(
      dirs.map((dir) => rm(dir, { recursive: true, force: true })),
    )
  })

  it("creates one clinic with six accounts and the expected demo volume", () => {
    expect(first?.status).toBe("created")
    if (first?.status !== "created") throw new Error("expected created")
    expect(
      first.credentials.map((credential) => credential.role).sort(),
    ).toEqual(["accountant", "doctor", "doctor", "nurse", "owner", "secretary"])
    expect(
      new Set(first.credentials.map((credential) => credential.email)).size,
    ).toBe(6)
    for (const credential of first.credentials) {
      expect(credential.email.endsWith(".invalid")).toBe(true)
      expect(credential.password.length).toBeGreaterThanOrEqual(20)
    }
    expect(first.counts.patients).toBe(40)
    expect(first.counts.visits).toBeGreaterThan(0)
    expect(first.counts.payments).toBeGreaterThan(0)
  })

  it("covers past, same-day and upcoming appointments in every state", async () => {
    const states = await openPglite(dataDir)
    try {
      const rows = await states.query<{ status: string; n: number }>(
        "SELECT status, count(*)::int AS n FROM appointments GROUP BY status",
      )
      const seen = new Set(rows.rows.map((row) => row.status))
      for (const status of [
        "booked",
        "confirmed",
        "arrived",
        "in_room",
        "done",
        "no_show",
        "cancelled",
      ]) {
        expect(seen.has(status)).toBe(true)
      }
      const today = await states.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM appointments WHERE starts_at >= TIMESTAMPTZ '2026-12-23T22:00:00Z' AND starts_at < TIMESTAMPTZ '2026-12-24T22:00:00Z'",
      )
      expect(today.rows[0]?.n).toBeGreaterThan(0)
    } finally {
      await states.close()
    }
  })

  it("sends nothing: the outbound message table stays empty", async () => {
    expect(
      await countRows(
        dataDir,
        "SELECT count(*)::int AS n FROM outbound_messages",
      ),
    ).toBe(0)
  })

  it("reruns without creating duplicates", async () => {
    const before = await countRows(
      dataDir,
      "SELECT count(*)::int AS n FROM appointments",
    )
    const again = await runDemoSeed({
      dataDir,
      env: ENV,
      now: () => new Date(FIXED_NOW),
    })
    expect(again).toEqual({ status: "already-seeded" })
    expect(
      await countRows(dataDir, "SELECT count(*)::int AS n FROM appointments"),
    ).toBe(before)
    expect(
      await countRows(dataDir, "SELECT count(*)::int AS n FROM users"),
    ).toBe(6)
  })

  it("spreads history across several weeks with completed visits on many days", async () => {
    const rows = await queryRows<{ ts: number; status: string }>(
      dataDir,
      "SELECT EXTRACT(EPOCH FROM starts_at)::float8 AS ts, status FROM appointments",
    )
    const stamps = rows.map((row) => row.ts * 1000)
    const spanDays = (Math.max(...stamps) - Math.min(...stamps)) / DAY_MS
    expect(spanDays).toBeGreaterThanOrEqual(28)
    const doneDays = new Set(
      rows
        .filter((row) => row.status === "done")
        .map((row) => cairoDate(new Date(row.ts * 1000).toISOString())),
    )
    expect(doneDays.size).toBeGreaterThanOrEqual(20)
  })

  it("dates each visit, prescription, charge and payment to its appointment's Cairo day", async () => {
    const visitRows = await queryRows<{ v: number; a: number }>(
      dataDir,
      `SELECT EXTRACT(EPOCH FROM v.created_at)::float8 AS v, EXTRACT(EPOCH FROM a.starts_at)::float8 AS a
       FROM visits v JOIN appointments a ON a.id = v.appointment_id`,
    )
    const rxRows = await queryRows<{ v: number; a: number }>(
      dataDir,
      `SELECT EXTRACT(EPOCH FROM p.created_at)::float8 AS v, EXTRACT(EPOCH FROM a.starts_at)::float8 AS a
       FROM prescriptions p JOIN visits vi ON vi.id = p.visit_id JOIN appointments a ON a.id = vi.appointment_id`,
    )
    const chargeRows = await queryRows<{ v: number; a: number }>(
      dataDir,
      `SELECT EXTRACT(EPOCH FROM c.created_at)::float8 AS v, EXTRACT(EPOCH FROM a.starts_at)::float8 AS a
       FROM charges c JOIN appointments a ON a.id = c.appointment_id`,
    )
    const paymentRows = await queryRows<{ v: number; a: number }>(
      dataDir,
      `SELECT EXTRACT(EPOCH FROM p.created_at)::float8 AS v, EXTRACT(EPOCH FROM a.starts_at)::float8 AS a
       FROM payments p JOIN charges c ON c.id = p.charge_id JOIN appointments a ON a.id = c.appointment_id`,
    )
    for (const rows of [visitRows, rxRows, chargeRows, paymentRows]) {
      expect(rows.length).toBeGreaterThan(0)
      for (const row of rows) {
        expect(cairoDate(new Date(row.v * 1000).toISOString())).toBe(
          cairoDate(new Date(row.a * 1000).toISOString()),
        )
        expect(row.v).toBeGreaterThanOrEqual(row.a)
      }
    }
  })

  it("balances every closed cashbox day and keeps cash inside its drawer's day", async () => {
    const drawers = await queryRows<{
      id: string
      opened: number
      closed: number | null
      expected: number | null
      counted: number | null
    }>(
      dataDir,
      `SELECT id, EXTRACT(EPOCH FROM opened_at)::float8 AS opened,
              EXTRACT(EPOCH FROM closed_at)::float8 AS closed,
              expected_piastres AS expected, counted_piastres AS counted
       FROM cashbox_sessions`,
    )
    const closed = drawers.filter((drawer) => drawer.closed !== null)
    expect(closed.length).toBeGreaterThanOrEqual(20)
    expect(drawers.length - closed.length).toBe(1)
    const dayOf = (seconds: number) =>
      cairoDate(new Date(seconds * 1000).toISOString())
    for (const drawer of closed) {
      expect(drawer.counted).toBe(drawer.expected)
      expect(dayOf(drawer.closed ?? 0)).toBe(dayOf(drawer.opened))
    }
    const cashRows = await queryRows<{ v: number; drawer: string }>(
      dataDir,
      `SELECT EXTRACT(EPOCH FROM p.created_at)::float8 AS v, p.cashbox_session_id AS drawer
       FROM payments p WHERE p.method = 'cash'
       UNION ALL
       SELECT EXTRACT(EPOCH FROM e.created_at)::float8 AS v, e.cashbox_session_id AS drawer FROM expenses e`,
    )
    expect(cashRows.length).toBeGreaterThan(0)
    const byId = new Map(drawers.map((drawer) => [drawer.id, drawer]))
    for (const row of cashRows) {
      const drawer = byId.get(row.drawer)
      expect(drawer).toBeDefined()
      expect(dayOf(row.v)).toBe(dayOf(drawer?.opened ?? 0))
    }
  })

  it("lets reception move today's seeded patients through the waiting list", async () => {
    const [clinic] = await queryRows<{ id: string; owner: string }>(
      dataDir,
      "SELECT c.id, m.user_id AS owner FROM clinics c JOIN memberships m ON m.clinic_id = c.id AND m.role = 'owner'",
    )
    const waiting = await queryRows<{ id: string; status: string }>(
      dataDir,
      `SELECT a.id, a.status FROM appointments a JOIN queue_entries q ON q.appointment_id = a.id
       WHERE a.status IN ('arrived', 'in_room') AND q.left_at IS NULL`,
    )
    expect(waiting.map((row) => row.status).sort()).toEqual([
      "arrived",
      "arrived",
      "in_room",
      "in_room",
    ])
    const client = await openPglite(dataDir)
    const database = createDatabase({ mode: "pglite", client })
    try {
      const appointments = createAppointmentsService({ clock: () => FIXED_NOW })
      for (const row of waiting) {
        const next = row.status === "arrived" ? "in_room" : "done"
        const moved = await withTenant(
          database,
          clinic?.id ?? "",
          clinic?.owner ?? "",
          (scope) =>
            appointments.patch(scope, row.id, {
              action: "transition",
              status: next,
            }),
        )
        expect(moved.status).toBe(next)
      }
    } finally {
      await database.close()
    }
  })

  it("covers every allergy status and publishes the booking page", async () => {
    const statuses = await queryRows<{ status: string }>(
      dataDir,
      "SELECT DISTINCT allergy_status AS status FROM patients ORDER BY 1",
    )
    expect(statuses.map((row) => row.status)).toEqual([
      "none_known",
      "recorded",
      "unknown",
    ])
    expect(
      await queryRows(
        dataDir,
        "SELECT published, reminders_enabled FROM clinics",
      ),
    ).toEqual([{ published: true, reminders_enabled: false }])
  })

  it(
    "records nothing in the future when seeded before the clinic opens",
    async () => {
      const early = await tempDir()
      const now = "2026-12-24T03:00:00.000Z"
      await runDemoSeed({
        dataDir: early,
        env: ENV,
        now: () => new Date(now),
      })
      for (const column of [
        "queue_entries.entered_at",
        "visits.created_at",
        "payments.created_at",
        "cashbox_sessions.opened_at",
      ]) {
        const table = column.split(".")[0]
        expect(
          await countRows(
            early,
            `SELECT count(*)::int AS n FROM ${table} WHERE ${column} > TIMESTAMPTZ '${now}'`,
          ),
        ).toBe(0)
      }
    },
    SETUP_TIMEOUT,
  )

  it("refuses a folder of other files and adds nothing to it", async () => {
    const folder = await tempDir()
    await writeFile(join(folder, "notes.txt"), "synthetic")
    await expect(runDemoSeed({ dataDir: folder, env: ENV })).rejects.toThrow(
      SeedRefusal,
    )
    expect(await readdir(folder)).toEqual(["notes.txt"])
  })

  it("refuses a database of another kind without migrating it", async () => {
    const foreign = await tempDir()
    const client = await openPglite(foreign)
    await client.exec("CREATE TABLE ledger (id int)")
    await client.close()
    await expect(runDemoSeed({ dataDir: foreign, env: ENV })).rejects.toThrow(
      SeedRefusal,
    )
    expect(
      await queryRows(
        foreign,
        "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'",
      ),
    ).toEqual([{ table_name: "ledger" }])
  })

  it(
    "refuses a database that holds a clinic it did not create",
    async () => {
      const foreign = await tempDir()
      const client = await openPglite(foreign)
      await runMigrations({ mode: "pglite", client })
      const database = createDatabase({ mode: "pglite", client })
      try {
        await registerOwner(
          database,
          {
            trustedOrigin: "http://127.0.0.1:5173",
            secret: ENV.CLINIC_AUTH_SECRET,
          },
          {
            name: "مالك آخر",
            email: "other-owner@demo.invalid",
            password: "synthetic-other-password-123",
            clinicName: "عيادة أخرى",
            clinicSlug: "other-clinic",
          },
        )
      } finally {
        await database.close()
      }
      await expect(runDemoSeed({ dataDir: foreign, env: ENV })).rejects.toThrow(
        SeedRefusal,
      )
    },
    SETUP_TIMEOUT,
  )
})
