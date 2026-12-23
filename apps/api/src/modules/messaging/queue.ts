import { type Id, type Instant, idSchema } from "@clinic-os/shared/base"
import { z } from "zod"
import type { MessageChannels } from "./channels.ts"
import { type DispatchOutcome, dispatchMessage } from "./dispatch.ts"
import type { DispatchScope } from "./dispatch-repo.ts"
import { outboxRepository } from "./outbox-repo.ts"
import { reconcileRepairPage } from "./outbox-service.ts"
import { preferencesRepository } from "./preferences-repo.ts"
import { scanRepository } from "./scan-repo.ts"

export const messageJobSchema = z.strictObject({
  clinicId: idSchema,
  messageId: idSchema,
  attempt: z.number().int().min(0).max(10),
})

export type MessageJob = z.output<typeof messageJobSchema>

export interface MessageQueuePort {
  enqueue(job: MessageJob): Promise<void>
  start(handler: (payload: unknown) => Promise<void>): Promise<void>
  stop(): Promise<void>
}

export interface MemoryQueueOptions {
  readonly maxAttempts?: number
}

export interface MemoryQueue extends MessageQueuePort {
  readonly pendingCount: number
  readonly exhaustedCount: number
  processAll(): Promise<void>
}

export function createMemoryQueue(
  options: MemoryQueueOptions = {},
): MemoryQueue {
  const maxAttempts = Math.max(1, options.maxAttempts ?? 3)
  const queued = new Map<string, MessageJob>()
  let handler: ((payload: unknown) => Promise<void>) | undefined
  let stopped = false
  let exhausted = 0
  let inFlight: Promise<void> | null = null

  const keyOf = (job: MessageJob) => `${job.clinicId}:${job.messageId}`

  const drain = async () => {
    while (handler !== undefined && queued.size > 0 && !stopped) {
      const next = queued.entries().next().value
      if (next === undefined) break
      const [key, job] = next
      queued.delete(key)
      try {
        await handler(job)
      } catch {
        const nextAttempt = job.attempt + 1
        if (nextAttempt < maxAttempts) {
          queued.set(key, { ...job, attempt: nextAttempt })
        } else {
          exhausted += 1
        }
      }
    }
  }

  return {
    get pendingCount() {
      return queued.size
    },
    get exhaustedCount() {
      return exhausted
    },
    async enqueue(job) {
      if (stopped) return
      const parsed = messageJobSchema.parse(job)
      const key = keyOf(parsed)
      if (!queued.has(key)) {
        queued.set(key, parsed)
      }
    },
    async start(fn) {
      stopped = false
      handler = fn
    },
    async processAll() {
      if (inFlight !== null) return inFlight
      inFlight = drain().finally(() => {
        inFlight = null
      })
      return inFlight
    },
    async stop() {
      stopped = true
      if (inFlight !== null) {
        await inFlight
      }
      handler = undefined
    },
  }
}

export interface PgBossDriver {
  start(): Promise<void>
  send(queueName: string, data: MessageJob, singletonKey: string): Promise<void>
  work(
    queueName: string,
    handler: (jobs: readonly { readonly data: unknown }[]) => Promise<void>,
  ): Promise<void>
  stop(options: { readonly graceful: boolean }): Promise<void>
}

export interface PgBossPortConfig {
  readonly databaseMode: "pglite" | "postgres"
  readonly connectionString: string
  readonly schema: string
  readonly queueName?: string
}

const SCHEMA_NAME_RE = /^[a-z][a-z0-9_]{0,62}$/

export function createPgBossPort(
  config: PgBossPortConfig,
  createDriver: (opts: {
    readonly connectionString: string
    readonly schema: string
  }) => PgBossDriver,
): MessageQueuePort {
  if (config.databaseMode === "pglite") {
    throw new Error("pg-boss cannot be opened on PGlite")
  }
  let parsedUrl: URL
  try {
    parsedUrl = new URL(config.connectionString)
  } catch {
    throw new Error("Invalid queue database URL")
  }
  if (
    parsedUrl.protocol !== "postgres:" &&
    parsedUrl.protocol !== "postgresql:"
  ) {
    throw new Error("Queue database URL must use PostgreSQL protocol")
  }
  if (!SCHEMA_NAME_RE.test(config.schema)) {
    throw new Error("Invalid queue schema name")
  }
  const queueName = config.queueName ?? "clinic-outbound-dispatch"
  const driver = createDriver({
    connectionString: config.connectionString,
    schema: config.schema,
  })
  return {
    async enqueue(job) {
      const parsed = messageJobSchema.parse(job)
      await driver.send(
        queueName,
        parsed,
        `${parsed.clinicId}:${parsed.messageId}`,
      )
    },
    async start(handler) {
      await driver.start()
      await driver.work(queueName, async (jobs) => {
        for (const job of jobs) {
          await handler(job.data)
        }
      })
    },
    async stop() {
      await driver.stop({ graceful: true })
    },
  }
}

export type WorkerErrorCode =
  "invalid_payload" | "wrong_clinic" | "clinic_tick_failed"

export interface MessagingWorkerDeps {
  readonly clinicIds: readonly Id[]
  readonly runInClinic: <T>(
    clinicId: Id,
    fn: (scope: DispatchScope) => Promise<T>,
  ) => Promise<T>
  readonly queue: MessageQueuePort
  readonly channels: MessageChannels
  readonly now: () => Instant
  readonly newId: () => Id
  readonly pageSize?: number
  readonly intervalMs?: number
  readonly dispatch?: typeof dispatchMessage
  readonly onError?: (code: WorkerErrorCode) => void
}

export interface MessagingWorker {
  start(): Promise<void>
  tick(): Promise<boolean>
  handleJob(payload: unknown): Promise<"rejected" | DispatchOutcome>
  stop(): Promise<void>
}

export function createMessagingWorker(
  deps: MessagingWorkerDeps,
): MessagingWorker {
  const allowedClinics = new Set(deps.clinicIds)
  const repairCursors = new Map<Id, Id | null>()
  const dueCursors = new Map<Id, Id | null>()
  const pageSize = Math.max(1, Math.min(Math.trunc(deps.pageSize ?? 100), 500))
  const intervalMs = Math.max(1_000, deps.intervalMs ?? 60_000)
  const runDispatch = deps.dispatch ?? dispatchMessage
  let timer: ReturnType<typeof setInterval> | null = null
  let activeTick: Promise<boolean> | null = null
  let stopping = false

  const reportError = (code: WorkerErrorCode) => {
    deps.onError?.(code)
  }

  const scanClinic = async (clinicId: Id) => {
    const now = deps.now()
    const repairAfter = repairCursors.get(clinicId) ?? null
    const settings = await deps.runInClinic(clinicId, async (scope) => {
      const cfg = await scanRepository.readClinicMessagingSettings(scope)
      if (cfg === undefined) return undefined
      const page = await reconcileRepairPage(
        scope,
        { afterId: repairAfter, limit: pageSize, now, settings: cfg },
        {
          repository: outboxRepository,
          getPreference: preferencesRepository.read,
          newId: deps.newId,
        },
      )
      repairCursors.set(clinicId, page.nextCursor)
      return cfg
    })
    if (settings === undefined) return

    const dueAfter = dueCursors.get(clinicId) ?? null
    const duePage = await deps.runInClinic(clinicId, (scope) =>
      scanRepository.listDueOutboundPage(scope, {
        afterId: dueAfter,
        limit: pageSize,
        now,
      }),
    )
    dueCursors.set(clinicId, duePage.nextCursor)
    for (const messageId of duePage.messageIds) {
      await deps.queue.enqueue({ clinicId, messageId, attempt: 0 })
    }
  }

  const runTick = async (): Promise<boolean> => {
    if (stopping || activeTick !== null) return false
    activeTick = (async () => {
      for (const clinicId of deps.clinicIds) {
        if (stopping) break
        try {
          await scanClinic(clinicId)
        } catch {
          reportError("clinic_tick_failed")
        }
      }
      return true
    })().finally(() => {
      activeTick = null
    })
    return activeTick
  }

  const handleJob = async (
    payload: unknown,
  ): Promise<"rejected" | DispatchOutcome> => {
    const parsed = messageJobSchema.safeParse(payload)
    if (!parsed.success) {
      reportError("invalid_payload")
      return "rejected"
    }
    const job = parsed.data
    if (!allowedClinics.has(job.clinicId)) {
      reportError("wrong_clinic")
      return "rejected"
    }
    return runDispatch(job.clinicId, job.messageId, {
      runInClinic: deps.runInClinic,
      channels: deps.channels,
      now: deps.now,
      newId: deps.newId,
    })
  }

  return {
    tick: runTick,
    handleJob,
    async start() {
      stopping = false
      await deps.queue.start(async (payload) => {
        await handleJob(payload)
      })
      await runTick()
      timer = setInterval(() => {
        void runTick()
      }, intervalMs)
      if (typeof timer.unref === "function") timer.unref()
    },
    async stop() {
      stopping = true
      if (timer !== null) {
        clearInterval(timer)
        timer = null
      }
      if (activeTick !== null) {
        await activeTick
      }
      await deps.queue.stop()
    },
  }
}
