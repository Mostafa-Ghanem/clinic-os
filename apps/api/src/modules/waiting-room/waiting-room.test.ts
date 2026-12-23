import { queueEntries } from "@clinic-os/db/schema/appointment-records"
import { branches, clinics } from "@clinic-os/db/schema/locations"
import { patients } from "@clinic-os/db/schema/patients"
import { appointments } from "@clinic-os/db/schema/scheduling"
import { services } from "@clinic-os/db/schema/services"
import { memberships, providers } from "@clinic-os/db/schema/staff"
import { createTestDatabase, type TestDatabase } from "@clinic-os/db/test"
import type { Id } from "@clinic-os/shared/base"
import { eq, sql } from "drizzle-orm"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { createApp } from "../../app.ts"
import { withTenant } from "../../lib/tenancy.ts"
import { type AuthConfig, createIdentity, signIn } from "../auth/instance.ts"
import { registerWaitingRoomRoutes } from "./routes.ts"

function id(n: number): Id {
  return `018f0f0f-0000-7000-8000-${n.toString(16).padStart(12, "0")}`
}

const CLINIC_A = id(0xf001)
const CLINIC_B = id(0xf002)
// Real user IDs come from the auth identities created in beforeAll.
const userIds: Record<string, Id> = {}
const BRANCH_A1 = id(0xf201)
const BRANCH_B1 = id(0xf202)
const PROVIDER_A = id(0xf301)
const SERVICE_A = id(0xf401)
const PATIENT_A = id(0xf501)
const APPT_1 = id(0xf601)
const APPT_2 = id(0xf602)
const APPT_B = id(0xf603)
const APPT_DELETED = id(0xf604)
const APPT_WRITER = id(0xf605)
const isPostgresMode =
  process.env.CLINIC_DB_MODE?.trim() === "postgres" ||
  Boolean(process.env.CLINIC_TEST_ADMIN_URL?.trim())
const DATE = "2026-01-05"
const START = "2026-01-05T08:00:00.000Z"
const END = "2026-01-05T08:30:00.000Z"
const TRUSTED_ORIGIN = "https://clinic.example.test"
const PASSWORD = "Synthetic-waiting-password-123"
const authConfig: AuthConfig = {
  trustedOrigin: TRUSTED_ORIGIN,
  secret: "synthetic-waiting-secret-with-32-characters",
}
const email = (local: string) =>
  `${local}${String.fromCharCode(64)}example.test`

let testDb: TestDatabase
let fakeNow = 0

interface Waiter {
  readonly ms: number
  readonly resolve: () => void
}
const waiters: Waiter[] = []

// The fake delay parks each poll until the test releases it, so polls are deterministic.
function fakeDelay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const waiter: Waiter = { ms, resolve }
    waiters.push(waiter)
    signal.addEventListener(
      "abort",
      () => {
        const index = waiters.indexOf(waiter)
        if (index >= 0) waiters.splice(index, 1)
        reject(new Error("aborted"))
      },
      { once: true },
    )
  })
}

function releaseNextPoll(): void {
  const waiter = waiters.shift()
  if (waiter === undefined) throw new Error("no poll is waiting")
  fakeNow += waiter.ms
  waiter.resolve()
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const decoder = new TextDecoder()

// Reads the next chunk, releasing parked polls until one arrives.
async function nextChunk(
  reader: ReadableStreamDefaultReader<Uint8Array>,
): Promise<string | null> {
  let result: ReadableStreamReadResult<Uint8Array> | undefined
  const pending = reader.read().then((value) => {
    result = value
    return value
  })
  for (let attempt = 0; attempt < 3000 && result === undefined; attempt++) {
    await sleep(2)
    if (result === undefined && waiters.length > 0) releaseNextPoll()
  }
  await pending
  if (result === undefined) throw new Error("stream did not produce a chunk")
  const value = result as ReadableStreamReadResult<Uint8Array>
  return value.done ? null : decoder.decode(value.value)
}

function snapshotOf(chunk: string | null): unknown {
  if (chunk === null) return null
  const match = /^event: snapshot\ndata: (.*)\n\n$/su.exec(chunk)
  return match === null ? undefined : JSON.parse(match[1] ?? "null")
}

function toCookieHeader(setCookies: readonly string[]): string {
  return setCookies
    .map((cookie) => cookie.split(";", 1)[0] ?? "")
    .filter((pair) => pair.length > 0)
    .join("; ")
}

async function asClinic(
  clinicId: Id,
  work: (
    tx: Parameters<Parameters<TestDatabase["database"]["transaction"]>[0]>[0],
  ) => Promise<void>,
): Promise<void> {
  await testDb.database.transaction(async (tx) => {
    await tx.setRole("clinic_app")
    await tx.setLocal("app.clinic_id", clinicId)
    await work(tx)
  })
}

describe("waiting-room event stream", () => {
  const cookies: Record<string, string> = {}
  let app: ReturnType<typeof createApp>

  function makeApp(maxOpenStreams = 10) {
    return createApp({
      logger: () => {},
      mountFeatures: (instance) =>
        registerWaitingRoomRoutes(instance, {
          database: testDb.database,
          config: authConfig,
          clock: () => fakeNow,
          delay: fakeDelay,
          maxOpenStreams,
        }),
    })
  }

  function streamPath(clinicId: Id, branchId: Id, date = DATE) {
    return `/v1/clinics/${clinicId}/waiting-room/stream?branchId=${branchId}&date=${date}`
  }

  async function open(
    path: string,
    cookie: string | null = cookies["owner-a"] ?? null,
    origin: string | undefined = TRUSTED_ORIGIN,
  ) {
    const headers = new Headers()
    if (cookie !== null) headers.set("cookie", cookie)
    if (origin !== undefined) headers.set("origin", origin)
    return app.request(path, { headers })
  }

  async function openReader(path: string) {
    const response = await open(path)
    expect(response.status).toBe(200)
    expect(response.headers.get("content-type")).toContain("text/event-stream")
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(response.headers.get("x-accel-buffering")).toBe("no")
    const body = response.body
    if (body === null) throw new Error("missing stream body")
    return body.getReader()
  }

  beforeAll(async () => {
    testDb = await createTestDatabase()
    app = makeApp()

    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      const people = [
        ["owner-a", "مالك أ"],
        ["accountant-a", "محاسب أ"],
        ["owner-b", "مالك ب"],
      ] as const
      for (const [local, name] of people) {
        const identity = await createIdentity(tx, authConfig, {
          name,
          email: email(`wait-${local}`),
          password: PASSWORD,
        })
        const signed = await signIn(
          tx,
          authConfig,
          { email: identity.email, password: PASSWORD },
          new Headers({ origin: TRUSTED_ORIGIN }),
        )
        cookies[local] = toCookieHeader(signed.cookies)
        userIds[local] = identity.id
      }
    })
  })

  afterAll(async () => {
    await testDb.close()
  })

  it("seeds two clinics with branches, appointments and a queue", async () => {
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_A)
      await tx.orm
        .insert(clinics)
        .values({ id: CLINIC_A, name: "عيادة أ", slug: "wait-a" })
    })
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_B)
      await tx.orm
        .insert(clinics)
        .values({ id: CLINIC_B, name: "عيادة ب", slug: "wait-b" })
    })
    await asClinic(CLINIC_A, async (tx) => {
      await tx.orm.insert(memberships).values([
        {
          id: id(0xf701),
          clinicId: CLINIC_A,
          userId: userIds["owner-a"] ?? "",
          role: "owner",
        },
        {
          id: id(0xf702),
          clinicId: CLINIC_A,
          userId: userIds["accountant-a"] ?? "",
          role: "accountant",
        },
      ])
      await tx.orm
        .insert(branches)
        .values({ id: BRANCH_A1, clinicId: CLINIC_A, name: "فرع أ1" })
      await tx.orm.insert(providers).values({
        id: PROVIDER_A,
        clinicId: CLINIC_A,
        userId: userIds["owner-a"] ?? "",
        displayName: "طبيب",
      })
      await tx.orm.insert(services).values({
        id: SERVICE_A,
        clinicId: CLINIC_A,
        nameAr: "كشف",
        kind: "consultation",
        durationMin: 30,
        pricePiastres: 10000,
      })
      await tx.orm.insert(patients).values({
        id: PATIENT_A,
        clinicId: CLINIC_A,
        fullName: "مريض",
        fullNameNormalized: "مريض",
        sex: "unknown",
      })
      await tx.orm.insert(appointments).values([
        appointmentRow(CLINIC_A, APPT_1, BRANCH_A1, "ABCD0123EF45"),
        {
          ...appointmentRow(CLINIC_A, APPT_2, BRANCH_A1, "WXYZ0123EF45"),
          startsAt: "2026-01-05T09:00:00.000Z",
          endsAt: "2026-01-05T09:30:00.000Z",
        },
      ])
    })
    await asClinic(CLINIC_B, async (tx) => {
      await tx.orm.insert(memberships).values({
        id: id(0xf703),
        clinicId: CLINIC_B,
        userId: userIds["owner-b"] ?? "",
        role: "owner",
      })
      await tx.orm
        .insert(branches)
        .values({ id: BRANCH_B1, clinicId: CLINIC_B, name: "فرع ب1" })
      await tx.orm.insert(providers).values({
        id: id(0xf302),
        clinicId: CLINIC_B,
        userId: userIds["owner-b"] ?? "",
        displayName: "طبيب ب",
      })
      await tx.orm.insert(services).values({
        id: id(0xf402),
        clinicId: CLINIC_B,
        nameAr: "كشف ب",
        kind: "consultation",
        durationMin: 30,
        pricePiastres: 10000,
      })
      await tx.orm.insert(patients).values({
        id: id(0xf502),
        clinicId: CLINIC_B,
        fullName: "مريض ب",
        fullNameNormalized: "مريض ب",
        sex: "unknown",
      })
      await tx.orm
        .insert(appointments)
        .values(
          appointmentRow(
            CLINIC_B,
            APPT_B,
            BRANCH_B1,
            "ZZZZ0123EF45",
            id(0xf302),
            id(0xf402),
            id(0xf502),
          ),
        )
      await tx.orm.insert(queueEntries).values({
        id: id(0xf801),
        clinicId: CLINIC_B,
        appointmentId: APPT_B,
        position: 1,
      })
    })
  })

  it("rejects anonymous, unauthorized, cross-tenant and wrong-origin requests", async () => {
    expect((await open(streamPath(CLINIC_A, BRANCH_A1), null)).status).toBe(401)
    expect(
      (await open(streamPath(CLINIC_A, BRANCH_A1), cookies["accountant-a"]))
        .status,
    ).toBe(403)
    expect(
      (await open(streamPath(CLINIC_B, BRANCH_B1), cookies["owner-a"])).status,
    ).toBe(403)
    expect(
      (await open(streamPath(CLINIC_A, BRANCH_B1), cookies["owner-a"])).status,
    ).toBe(404)
    expect(
      (
        await open(
          streamPath(CLINIC_A, BRANCH_A1),
          cookies["owner-a"],
          "https://evil.example.test",
        )
      ).status,
    ).toBe(403)
    expect(
      (await open(`${streamPath(CLINIC_A, BRANCH_A1)}&date=${DATE}`)).status,
    ).toBe(400)
    expect(
      (
        await open(
          `/v1/clinics/${CLINIC_A}/waiting-room/stream?branchId=${BRANCH_A1}&date=1999-12-31`,
        )
      ).status,
    ).toBe(400)
  })

  it("sends retry, an empty initial snapshot, and only the arrived and in-room rows", async () => {
    const reader = await openReader(streamPath(CLINIC_A, BRANCH_A1))
    expect(await nextChunk(reader)).toBe("retry: 3000\n\n")
    expect(snapshotOf(await nextChunk(reader))).toEqual({ data: [] })

    await asClinic(CLINIC_A, async (tx) => {
      await tx.orm
        .update(appointments)
        .set({ status: "arrived" })
        .where(eq(appointments.id, APPT_1))
      await tx.orm.insert(queueEntries).values({
        id: id(0xf802),
        clinicId: CLINIC_A,
        appointmentId: APPT_1,
        position: 1,
      })
    })
    const arrived = snapshotOf(await nextChunk(reader))
    expect(arrived).toEqual({
      data: [{ position: 1, bookingCode: "ABCD0123EF45", status: "arrived" }],
    })
    expect(JSON.stringify(arrived)).not.toContain("ZZZZ")
    expect(JSON.stringify(arrived)).not.toContain(APPT_1)

    // Unchanged data writes nothing, and a heartbeat follows after 15 seconds.
    const heartbeat = await nextChunk(reader)
    expect(heartbeat).toBe(": heartbeat\n\n")

    await asClinic(CLINIC_A, async (tx) => {
      await tx.orm
        .update(appointments)
        .set({ status: "in_room" })
        .where(eq(appointments.id, APPT_1))
    })
    expect(snapshotOf(await nextChunk(reader))).toEqual({
      data: [{ position: 1, bookingCode: "ABCD0123EF45", status: "in_room" }],
    })

    await asClinic(CLINIC_A, async (tx) => {
      await tx.orm
        .update(appointments)
        .set({ status: "done" })
        .where(eq(appointments.id, APPT_1))
    })
    expect(snapshotOf(await nextChunk(reader))).toEqual({ data: [] })
    await reader.cancel()
  })

  it("announces revoked access and ends the stream after membership is removed", async () => {
    const reader = await openReader(streamPath(CLINIC_A, BRANCH_A1))
    await nextChunk(reader)
    await nextChunk(reader)
    await testDb.admin.query(
      "UPDATE memberships SET active = false WHERE clinic_id = $1 AND user_id = $2",
      [CLINIC_A, userIds["owner-a"]],
    )
    expect(await nextChunk(reader)).toBe("event: revoked\ndata: {}\n\n")
    expect(await nextChunk(reader)).toBeNull()
    await testDb.admin.query(
      "UPDATE memberships SET active = true WHERE clinic_id = $1 AND user_id = $2",
      [CLINIC_A, userIds["owner-a"]],
    )
  })

  it("stops pending polls when the client disconnects", async () => {
    const reader = await openReader(streamPath(CLINIC_A, BRANCH_A1))
    await nextChunk(reader)
    await nextChunk(reader)
    await reader.cancel()
    await sleep(10)
    expect(waiters.length).toBe(0)
  })

  it("rotates a connection after five minutes", async () => {
    const reader = await openReader(streamPath(CLINIC_A, BRANCH_A1))
    await nextChunk(reader)
    await nextChunk(reader)
    let ended = false
    for (let index = 0; index < 400 && !ended; index++) {
      const chunk = await nextChunk(reader)
      if (chunk === null) ended = true
    }
    expect(ended).toBe(true)
  })

  it("caps open streams per process and frees the slot on disconnect", async () => {
    const capped = makeApp(1)
    const first = await capped.request(streamPath(CLINIC_A, BRANCH_A1), {
      headers: new Headers({
        cookie: cookies["owner-a"] ?? "",
        origin: TRUSTED_ORIGIN,
      }),
    })
    expect(first.status).toBe(200)
    const reader = first.body?.getReader()
    if (reader === undefined) throw new Error("missing body")
    await nextChunk(reader)
    const second = await capped.request(streamPath(CLINIC_A, BRANCH_A1), {
      headers: new Headers({
        cookie: cookies["owner-a"] ?? "",
        origin: TRUSTED_ORIGIN,
      }),
    })
    expect(second.status).toBe(429)
    await reader.cancel()
    const third = await capped.request(streamPath(CLINIC_A, BRANCH_A1), {
      headers: new Headers({
        cookie: cookies["owner-a"] ?? "",
        origin: TRUSTED_ORIGIN,
      }),
    })
    expect(third.status).toBe(200)
    await third.body?.cancel()
  })

  it("hides soft-deleted appointments even when their queue entry is still live", async () => {
    await asClinic(CLINIC_A, async (tx) => {
      await tx.orm.insert(appointments).values({
        ...appointmentRow(CLINIC_A, APPT_DELETED, BRANCH_A1, "DELE0123EF45"),
        startsAt: "2026-01-05T10:00:00.000Z",
        endsAt: "2026-01-05T10:30:00.000Z",
        status: "arrived",
        deletedAt: "2026-01-05T07:00:00.000Z",
      })
      await tx.orm.insert(queueEntries).values({
        id: id(0xf803),
        clinicId: CLINIC_A,
        appointmentId: APPT_DELETED,
        position: 9,
      })
    })
    const reader = await openReader(streamPath(CLINIC_A, BRANCH_A1))
    expect(await nextChunk(reader)).toBe("retry: 3000\n\n")
    const snapshot = snapshotOf(await nextChunk(reader))
    expect(JSON.stringify(snapshot)).not.toContain("DELE0123EF45")
    await reader.cancel()
  })

  it.skipIf(!isPostgresMode)(
    "keeps a second app instance on the previous snapshot until the writer commits (postgres CI only)",
    async () => {
      // Second app instance: its own open-stream cap, polling the same database.
      const second = makeApp()
      const opened = await second.request(streamPath(CLINIC_A, BRANCH_A1), {
        headers: new Headers({
          cookie: cookies["owner-a"] ?? "",
          origin: TRUSTED_ORIGIN,
        }),
      })
      expect(opened.status).toBe(200)
      const body = opened.body
      if (body === null) throw new Error("missing stream body")
      const reader = body.getReader()
      // The writer and the stream are released on every path, so a failed
      // assertion cannot leave a transaction open for the hook to wait on.
      let commitWriter = () => {}
      let writer: Promise<void> | undefined
      try {
        expect(await withTimeout(nextChunk(reader), 10000, "retry")).toBe(
          "retry: 3000\n\n",
        )
        const before = snapshotOf(
          await withTimeout(nextChunk(reader), 10000, "initial snapshot"),
        )
        expect(JSON.stringify(before)).not.toContain("WRIT0123EF45")

        // Writer on its own connection: inserts an arrived row and holds the transaction open.
        let writerReady = () => {}
        const ready = new Promise<void>((resolve) => {
          writerReady = resolve
        })
        const commitGate = new Promise<void>((resolve) => {
          commitWriter = resolve
        })
        let writerPid = Number.NaN
        writer = withTenant(
          testDb.database,
          CLINIC_A,
          userIds["owner-a"] ?? "",
          async (scope) => {
            const [self] = await scope.orm.execute(
              sql`SELECT pg_backend_pid() AS pid`,
            )
            writerPid = Number((self as { pid?: number | string }).pid)
            await scope.orm.insert(appointments).values({
              ...appointmentRow(
                CLINIC_A,
                APPT_WRITER,
                BRANCH_A1,
                "WRIT0123EF45",
              ),
              startsAt: "2026-01-05T11:00:00.000Z",
              endsAt: "2026-01-05T11:30:00.000Z",
              status: "arrived",
            })
            await scope.orm.insert(queueEntries).values({
              id: id(0xf805),
              clinicId: CLINIC_A,
              appointmentId: APPT_WRITER,
              position: 7,
            })
            writerReady()
            await commitGate
          },
        )
        await withTimeout(ready, 10000, "writer ready")

        // Probe on a third connection: its PID must differ from the blocked writer's.
        const probePid = await withTenant(
          testDb.database,
          CLINIC_A,
          userIds["owner-a"] ?? "",
          async (scope) => {
            const [row] = await scope.orm.execute(
              sql`SELECT pg_backend_pid() AS pid`,
            )
            return Number((row as { pid?: number | string }).pid)
          },
        )
        expect(Number.isFinite(writerPid)).toBe(true)
        expect(probePid).not.toBe(writerPid)

        // The stream polls only while a read is pending, so request the next
        // event first, then wait for that poll to park and release it.
        const pending = reader.read()
        await withTimeout(waitForWaiter(), 10000, "poll parked")
        releaseNextPoll()
        // The poll runs while the writer is uncommitted and must not see the row.
        const early = await Promise.race([
          pending.then(() => "chunk"),
          sleep(400).then(() => "none"),
        ])
        expect(early).toBe("none")

        commitWriter()
        await withTimeout(writer, 10000, "writer commit")
        await withTimeout(waitForWaiter(), 10000, "next poll parked")
        releaseNextPoll()
        const next = await withTimeout(pending, 10000, "post-commit poll")
        expect(next.done).toBe(false)
        expect(snapshotOf(decoder.decode(next.value as Uint8Array))).toEqual({
          data: [
            { position: 7, bookingCode: "WRIT0123EF45", status: "arrived" },
          ],
        })
      } finally {
        commitWriter()
        if (writer !== undefined) await writer.catch(() => undefined)
        await reader.cancel().catch(() => undefined)
      }
    },
  )
})

// Fails a hung wait instead of letting the CI job run to its own timeout.
function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  label: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`timed out waiting for ${label}`)),
        ms,
      )
    }),
  ]).finally(() => clearTimeout(timer))
}

async function waitForWaiter(): Promise<void> {
  for (let attempt = 0; attempt < 5000 && waiters.length === 0; attempt++) {
    await sleep(2)
  }
  if (waiters.length === 0) throw new Error("no poll is waiting")
}

function appointmentRow(
  clinicId: Id,
  appointmentId: Id,
  branchId: Id,
  bookingCode: string,
  providerId: Id = PROVIDER_A,
  serviceId: Id = SERVICE_A,
  patientId: Id = PATIENT_A,
) {
  return {
    id: appointmentId,
    clinicId,
    patientId,
    providerId,
    serviceId,
    branchId,
    startsAt: START,
    endsAt: END,
    status: "booked" as const,
    source: "phone" as const,
    bookingCode,
  }
}
