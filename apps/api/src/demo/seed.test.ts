import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createDatabase, openPglite } from "@clinic-os/db/db"
import { runMigrations } from "@clinic-os/db/migrate"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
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
const SETUP_TIMEOUT = 240_000

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "clinic-demo-seed-"))
  dirs.push(dir)
  return dir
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
