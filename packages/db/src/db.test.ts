import { Pool, type PoolClient } from "pg"
import { describe, expect, it, vi } from "vitest"
import { createDatabase, openPglite } from "./db.ts"

describe("database transactions", () => {
  it("rejects swallowed query errors on PostgreSQL and PGlite", async () => {
    const commands: string[] = []
    let aborted = false
    let destroyed = false
    const client = {
      async query(query: string | { text: string }) {
        const command = typeof query === "string" ? query : query.text
        commands.push(command)
        if (command === "SELECT 1 / 0") {
          aborted = true
          throw new Error("simulated query error")
        }
        return {
          command: command === "COMMIT" && aborted ? "ROLLBACK" : command,
          rows: [],
          rowCount: 0,
        }
      },
      release(destroy?: boolean) {
        destroyed = destroy === true
      },
    } as unknown as PoolClient
    const connect = vi.spyOn(Pool.prototype, "connect")
    connect.mockImplementation((() =>
      Promise.resolve(client)) as unknown as typeof Pool.prototype.connect)

    try {
      const database = createDatabase({
        mode: "postgres",
        url: "postgres://synthetic.invalid/clinic",
      })
      await expect(
        database.transaction(async (transaction) => {
          try {
            await transaction.query("SELECT 1 / 0")
          } catch {}
          return "completed"
        }),
      ).rejects.toThrow("PostgreSQL transaction did not commit")
      expect(commands).toEqual(["BEGIN", "SELECT 1 / 0", "COMMIT", "ROLLBACK"])
      expect(destroyed).toBe(false)
      await database.close()
    } finally {
      connect.mockRestore()
    }

    const pgliteClient = await openPglite()
    const pgliteDatabase = createDatabase({
      mode: "pglite",
      client: pgliteClient,
    })
    try {
      await expect(
        pgliteDatabase.transaction(async (transaction) => {
          try {
            await transaction.query("SELECT 1 / 0")
          } catch {}
          return "completed"
        }),
      ).rejects.toThrow()
    } finally {
      await pgliteDatabase.close()
    }
  })
})
