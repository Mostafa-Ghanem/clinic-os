import { mkdir } from "node:fs/promises"
import { dirname, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { createDatabase, type Database, openPglite } from "@clinic-os/db/db"
import { runMigrations } from "@clinic-os/db/migrate"
import { type ServerType, serve } from "@hono/node-server"
import { createApp } from "./app.ts"
import { openLocalPrivateStorage } from "./modules/attachments/local-storage.ts"
import { readTrustedRelays } from "./modules/auth/sign-in-limit.ts"
import { readRuntimeConfig } from "./runtime-config.ts"

function closeServer(server: ServerType): Promise<void> {
  return new Promise((resolveClose, rejectClose) => {
    server.close((error) => {
      if (error === undefined) resolveClose()
      else rejectClose(error)
    })
  })
}

async function closeResources(
  server: ServerType | undefined,
  database: Database,
): Promise<void> {
  if (server !== undefined) {
    try {
      await closeServer(server)
    } catch {
      // The server may already be stopped after an asynchronous listen error.
    }
  }
  await database.close()
}

async function startServer(): Promise<void> {
  const config = readRuntimeConfig(process.env)
  const trustedRelays = readTrustedRelays(process.env)
  let client: Awaited<ReturnType<typeof openPglite>> | undefined
  let database: Database | undefined
  let server: ServerType | undefined

  try {
    if (config.database.mode === "pglite") {
      const dataDir = fileURLToPath(
        new URL("../../../.turbo/clinic-pg", import.meta.url),
      )
      await mkdir(dirname(dataDir), { recursive: true })
      client = await openPglite(dataDir)
      await runMigrations({ mode: "pglite", client })
      database = createDatabase({ mode: "pglite", client })
      client = undefined
    } else {
      database = createDatabase({ mode: "postgres", url: config.database.url })
    }

    if (database === undefined) {
      throw new Error("Database initialization failed")
    }
    if (config.attachmentRoot !== undefined) {
      // Startup fails on an insecure directory. Mounting the instance is T1-07c's work.
      await openLocalPrivateStorage({
        root: config.attachmentRoot,
        reservedRoots: [fileURLToPath(new URL("../../web/", import.meta.url))],
      })
    }
    const app = createApp({
      logger: (record) => console.log(JSON.stringify(record)),
      ...(config.attachmentRoot === undefined
        ? {}
        : { attachmentRoot: config.attachmentRoot }),
      auth: {
        database,
        ...(trustedRelays === undefined ? {} : { trustedRelays }),
        config: {
          trustedOrigin: config.trustedOrigin,
          secret: config.authSecret,
          ...(config.bootstrapToken === undefined
            ? {}
            : { bootstrapToken: config.bootstrapToken }),
        },
      },
    })
    server = serve({
      fetch: app.fetch,
      hostname: "127.0.0.1",
      port: config.port,
    })

    const activeServer = server
    const activeDatabase = database
    if (activeServer === undefined || activeDatabase === undefined) {
      throw new Error("API startup did not create its resources")
    }
    let shutdownPromise: Promise<void> | undefined
    const shutdown = (): Promise<void> => {
      shutdownPromise ??= closeResources(activeServer, activeDatabase)
      return shutdownPromise
    }
    const stop = () => {
      void shutdown().catch(() => {
        process.exitCode = 1
      })
    }
    process.once("SIGINT", stop)
    process.once("SIGTERM", stop)
    activeServer.once("error", stop)
  } catch (error) {
    if (database !== undefined) {
      try {
        await closeResources(server, database)
      } catch {
        // Preserve the original startup failure.
      }
    } else if (client !== undefined) {
      try {
        await client.close()
      } catch {
        // Preserve the original startup failure.
      }
    }
    throw error
  }
}

const entry = process.argv[1]
if (
  entry !== undefined &&
  pathToFileURL(resolve(entry)).href === import.meta.url
) {
  startServer().catch(() => {
    console.error("API startup failed")
    process.exitCode = 1
  })
}
