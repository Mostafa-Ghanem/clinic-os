import { type ChildProcess, spawn } from "node:child_process"
import { mkdtemp, rm } from "node:fs/promises"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

const CLINIC = "018f2f0f-0000-7000-8000-000000000001"

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer()
    probe.once("error", reject)
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address()
      const port = typeof address === "object" && address ? address.port : 0
      probe.close(() => resolve(port))
    })
  })
}

// Starts the real entry point, so anything it forgets to mount fails here.
describe("the running API server", () => {
  let server: ChildProcess | undefined
  let dataDir = ""
  let origin = ""

  beforeAll(async () => {
    dataDir = await mkdtemp(join(tmpdir(), "clinic-server-test-"))
    const port = await freePort()
    origin = `http://127.0.0.1:${port}`
    server = spawn(
      process.execPath,
      [
        "--experimental-strip-types",
        fileURLToPath(new URL("./index.ts", import.meta.url)),
      ],
      {
        env: {
          SystemRoot: process.env.SystemRoot,
          PATH: process.env.PATH,
          NODE_ENV: "test",
          PORT: String(port),
          CLINIC_PGLITE_DIR: join(dataDir, "db"),
          CLINIC_AUTH_SECRET: "synthetic-server-test-secret-32-chars!!",
        },
        stdio: "ignore",
      },
    )
    for (let attempt = 0; attempt < 300; attempt += 1) {
      const up = await fetch(`${origin}/health`).then(
        (response) => response.ok,
        () => false,
      )
      if (up) return
      await new Promise((resolve) => setTimeout(resolve, 200))
    }
    throw new Error("API server did not start")
  }, 90_000)

  afterAll(async () => {
    if (server !== undefined && server.exitCode === null) {
      const exited = new Promise((resolve) => server?.once("exit", resolve))
      server.kill()
      await exited
    }
    await rm(dataDir, { recursive: true, force: true, maxRetries: 5 })
  })

  it.each([
    "services",
    "settings",
    "appointments",
    "booking-settings",
    `patients/${CLINIC}/medical-access`,
  ])(
    "asks for a session on /%s instead of answering not found",
    async (resource) => {
      const response = await fetch(`${origin}/v1/clinics/${CLINIC}/${resource}`)
      expect(response.status).toBe(401)
    },
  )
})
