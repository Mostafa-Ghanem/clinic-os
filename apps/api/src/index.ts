import { mkdir } from "node:fs/promises"
import { dirname, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { createDatabase, type Database, openPglite } from "@clinic-os/db/db"
import { runMigrations } from "@clinic-os/db/migrate"
import { type ServerType, serve } from "@hono/node-server"
import { v7 as uuidv7 } from "uuid"
import { createApp } from "./app.ts"
import { createBookingRuntimeAdapters } from "./lanes/booking.ts"
import { openLocalPrivateStorage } from "./modules/attachments/local-storage.ts"
import { readTrustedRelays } from "./modules/auth/sign-in-limit.ts"
import { consumeSmsCeiling } from "./modules/booking/limits.ts"
import type { BookingSetup } from "./modules/booking/routes.ts"
import type { CallbackRoutesSetup } from "./modules/messaging/callback-routes.ts"
import {
  createFakeCallbackVerifier,
  createFakeChannels,
  type MessageChannels,
} from "./modules/messaging/channels.ts"
import {
  createMemoryQueue,
  createMessagingWorker,
  type MessagingWorker,
} from "./modules/messaging/queue.ts"
import { createWaitlistDispatcher } from "./modules/waitlist/dispatcher.ts"
import { type RuntimeEnvironment, readRuntimeConfig } from "./runtime-config.ts"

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
  worker?: MessagingWorker,
): Promise<void> {
  if (worker !== undefined) {
    try {
      await worker.stop()
    } catch {
      // Preserve shutdown progress even if the worker stop fails.
    }
  }
  if (server !== undefined) {
    try {
      await closeServer(server)
    } catch {
      // The server may already be stopped after an asynchronous listen error.
    }
  }
  await database.close()
}

// Runs waiting-list sending beside the messaging worker and stops with it.
function withOfferSender(
  worker: MessagingWorker,
  clinicIds: readonly string[],
  sendOffers: (clinicId: string) => Promise<unknown>,
): MessagingWorker {
  let active: Promise<void> | undefined
  const timer = setInterval(() => {
    active ??= (async () => {
      for (const clinicId of clinicIds) {
        // One clinic's failure waits for the next tick without blocking others.
        await sendOffers(clinicId).catch(() => {
          console.error("Waiting list tick failed")
        })
      }
    })().finally(() => {
      active = undefined
    })
  }, 60_000)
  timer.unref()
  return {
    ...worker,
    async stop() {
      clearInterval(timer)
      await active
      await worker.stop()
    },
  }
}

export async function assertNonPrivilegedDbRole(
  database: Database,
): Promise<void> {
  // Every role the login can reach counts, whatever its INHERIT or SET options.
  const result = await database.transaction((tx) =>
    tx.query<{ privileged: boolean; foreign_role: boolean; owner: boolean }>(
      `WITH RECURSIVE reachable (oid) AS (
         SELECT oid FROM pg_roles WHERE rolname = session_user
         UNION
         SELECT m.roleid FROM pg_auth_members m JOIN reachable r ON r.oid = m.member
       )
       SELECT
         bool_or(p.rolsuper OR p.rolbypassrls OR p.rolcreaterole OR p.rolreplication) AS privileged,
         bool_or(p.rolname <> session_user
           AND p.rolname NOT IN ('clinic_app', 'clinic_auth', 'clinic_public')) AS foreign_role,
         EXISTS (
           SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE c.relowner IN (SELECT oid FROM reachable)
             AND n.nspname NOT LIKE 'pg\\_%' AND n.nspname <> 'information_schema'
         ) AS owner
       FROM pg_roles p JOIN reachable r ON r.oid = p.oid`,
    ),
  )
  const role = result.rows[0]
  if (role === undefined || role.privileged !== false) {
    throw new Error(
      "Database role must not have or reach SUPERUSER, BYPASSRLS, CREATEROLE or REPLICATION",
    )
  }
  if (role.foreign_role !== false) {
    throw new Error("Database role may only be a member of the clinic roles")
  }
  if (role.owner !== false) {
    throw new Error("Database role must not own tables")
  }
}

export interface StartOptions {
  readonly env?: RuntimeEnvironment
  // Test seams. Production uses the configured database and the fake channels.
  readonly database?: Database
  readonly channels?: MessageChannels
}

export interface RunningServer {
  stop(): Promise<void>
}

export async function startServer(
  options: StartOptions = {},
): Promise<RunningServer> {
  const env = options.env ?? process.env
  const config = readRuntimeConfig(env)
  if (config.nodeEnv === "unset") {
    console.error(
      "Warning: NODE_ENV is unset; set NODE_ENV=production in live deployments",
    )
  }
  const trustedRelays = readTrustedRelays(env)
  let client: Awaited<ReturnType<typeof openPglite>> | undefined
  let database: Database | undefined
  let server: ServerType | undefined
  let worker: MessagingWorker | undefined

  try {
    if (options.database !== undefined) {
      database = options.database
    } else if (config.database.mode === "pglite") {
      const dataDir =
        config.database.dataDir ??
        fileURLToPath(new URL("../../../.turbo/clinic-pg", import.meta.url))
      await mkdir(dirname(dataDir), { recursive: true })
      client = await openPglite(dataDir)
      await runMigrations({ mode: "pglite", client })
      database = createDatabase({ mode: "pglite", client })
      client = undefined
    } else {
      database = createDatabase({ mode: "postgres", url: config.database.url })
      await assertNonPrivilegedDbRole(database)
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
    let booking: BookingSetup | undefined
    let messagingCallbacks: CallbackRoutesSetup | undefined
    if (config.booking !== undefined) {
      if (!config.booking.syntheticMode) {
        throw new Error(
          "Booking runtime requires explicit CLINIC_SYNTHETIC_MODE=true until live providers are configured",
        )
      }
      const bookingConfig = config.booking
      const adapters = createBookingRuntimeAdapters({
        syntheticMode: true,
        depositEnabled: bookingConfig.depositEnabled,
      })
      const fakeChannels =
        options.channels ?? createFakeChannels(`${uuidv7()}-`)
      booking = {
        database,
        secret: bookingConfig.secret,
        otpSecret: Buffer.from(bookingConfig.otpSecret, "utf8"),
        ...(trustedRelays === undefined ? {} : { trustedRelays }),
        sms: {
          // An injected live channel needs a bot check, like any live sender.
          ...(fakeChannels.sms.synthetic === true
            ? { synthetic: true as const }
            : {}),
          async send({ phoneE164, code }) {
            const result = await fakeChannels.sms.send({
              idempotencyKey: uuidv7(),
              destination: phoneE164,
              text: code,
            })
            if (result.kind !== "accepted") {
              throw new Error("The booking code was not accepted for sending")
            }
            return { providerMessageId: result.providerMessageId }
          },
        },
        bookingPorts: adapters.bookingPorts,
        managePorts: adapters.managePorts,
      }
      if (bookingConfig.callbackSecret !== undefined) {
        const senderClinics = new Map<string, string>(
          bookingConfig.clinicIds.map((id) => [id, id]),
        )
        const verifier = createFakeCallbackVerifier(
          bookingConfig.callbackSecret,
          senderClinics,
        )
        messagingCallbacks = { database, verifier }
      }
      if (bookingConfig.clinicIds.length > 0) {
        const activeDb = database
        const queue = createMemoryQueue()
        worker = createMessagingWorker({
          clinicIds: bookingConfig.clinicIds,
          runInClinic: (clinicId, fn) =>
            activeDb.transaction(async (tx) => {
              await tx.setRole("clinic_app")
              await tx.setLocal("app.clinic_id", clinicId)
              return fn({ clinicId, orm: tx.orm })
            }),
          queue,
          channels: fakeChannels,
          now: () => new Date().toISOString(),
          newId: uuidv7,
        })
        await worker.start()

        const sendOffers = createWaitlistDispatcher({
          runInClinic: (clinicId, fn) =>
            activeDb.transaction(async (tx) => {
              await tx.setRole("clinic_app")
              await tx.setLocal("app.clinic_id", clinicId)
              return fn({ clinicId, orm: tx.orm })
            }),
          channels: fakeChannels,
          secret: config.authSecret,
          publicOrigin: config.trustedOrigin,
          now: () => new Date().toISOString(),
          // Offer texts count against the same ceilings as booking codes.
          reserveText: (slug) =>
            consumeSmsCeiling(activeDb, {
              secret: bookingConfig.secret,
              slug,
              nowMs: Date.now(),
            }),
        })
        worker = withOfferSender(worker, bookingConfig.clinicIds, sendOffers)
      }
    }

    const authConfig = {
      trustedOrigin: config.trustedOrigin,
      secret: config.authSecret,
      ...(config.bootstrapToken === undefined
        ? {}
        : { bootstrapToken: config.bootstrapToken }),
    }
    const app = createApp({
      logger: (record) => console.log(JSON.stringify(record)),
      services: { database, config: authConfig },
      ...(config.attachmentRoot === undefined
        ? {}
        : { attachmentRoot: config.attachmentRoot }),
      ...(booking === undefined ? {} : { booking }),
      ...(messagingCallbacks === undefined ? {} : { messagingCallbacks }),
      auth: {
        database,
        ...(trustedRelays === undefined ? {} : { trustedRelays }),
        config: authConfig,
      },
    })
    server = serve({
      fetch: app.fetch,
      hostname: "127.0.0.1",
      port: config.port,
    })

    const activeServer = server
    const activeDatabase = database
    const activeWorker = worker
    if (activeServer === undefined || activeDatabase === undefined) {
      throw new Error("API startup did not create its resources")
    }
    let shutdownPromise: Promise<void> | undefined
    const shutdown = (): Promise<void> => {
      process.removeListener("SIGINT", stop)
      process.removeListener("SIGTERM", stop)
      shutdownPromise ??= closeResources(
        activeServer,
        activeDatabase,
        activeWorker,
      )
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
    return { stop: shutdown }
  } catch (error) {
    if (database !== undefined) {
      try {
        await closeResources(server, database, worker)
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
