import { branches, clinics } from "@clinic-os/db/schema/locations"
import { patients } from "@clinic-os/db/schema/patients"
import { services } from "@clinic-os/db/schema/services"
import { memberships, providers } from "@clinic-os/db/schema/staff"
import { createTestDatabase, type TestDatabase } from "@clinic-os/db/test"
import type { Id } from "@clinic-os/shared/base"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { createApp } from "../../app.ts"
import { registerScheduling } from "../../lanes/scheduling.ts"
import { type AuthConfig, createIdentity, signIn } from "../auth/instance.ts"

function id(n: number): Id {
  return `018f0f0f-0000-7000-8000-${n.toString(16).padStart(12, "0")}`
}

// Synthetic fixture only: no real patient, staff or clinic data.
const CLINIC_A = id(0x1a01)
const CLINIC_B = id(0x1a02)
const BRANCH_A = id(0x1b01)
const PROVIDER_A = id(0x1c01)
const SERVICE_A = id(0x1d01)
const PATIENT_A = id(0x1e01)
const BOOKING_CODE = "LANE00000001"
const DATE = "2026-12-23" // a Wednesday in Africa/Cairo
const DAY_QUERY = `date=${DATE}&branchId=${BRANCH_A}&providerId=${PROVIDER_A}&serviceId=${SERVICE_A}`
const TRUSTED_ORIGIN = "https://clinic.example.test"
const PASSWORD = "Synthetic-lane-password-123"
const authConfig: AuthConfig = {
  trustedOrigin: TRUSTED_ORIGIN,
  secret: "synthetic-lane-secret-with-32-characters",
}
const email = (local: string) =>
  `${local}${String.fromCharCode(64)}example.test`

// Cairo is UTC+2 in December: 09:00 local is 07:00Z.
const SLOT_0700 = "2026-12-23T07:00:00.000Z"
const SLOT_0715 = "2026-12-23T07:15:00.000Z"
const SLOT_0730 = "2026-12-23T07:30:00.000Z"

let testDb: TestDatabase
let fakeNow = Date.parse("2026-12-23T07:05:00.000Z")

interface Waiter {
  readonly ms: number
  readonly resolve: () => void
}
const waiters: Waiter[] = []

// Parks each stream poll until the test releases it, so polls are deterministic.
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

// Skips the retry hint and heartbeats so each read is the next snapshot.
async function nextSnapshot(
  reader: ReadableStreamDefaultReader<Uint8Array>,
): Promise<unknown> {
  for (let attempt = 0; attempt < 10; attempt++) {
    const chunk = await nextChunk(reader)
    if (chunk === null) return null
    const snapshot = snapshotOf(chunk)
    if (snapshot !== undefined) return snapshot
  }
  throw new Error("no snapshot arrived")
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

const cookies: Record<string, string> = {}
const userIds: Record<string, Id> = {}

describe("scheduling lane mounted through the real registrars", () => {
  let app: ReturnType<typeof createApp>

  function call(
    method: "GET" | "POST" | "PATCH",
    path: string,
    cookie: string,
    body?: unknown,
  ) {
    const headers = new Headers({ origin: TRUSTED_ORIGIN, cookie })
    if (body !== undefined) headers.set("content-type", "application/json")
    return app.request(path, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
  }

  async function openStream(cookie: string, branchId: Id = BRANCH_A) {
    const headers = new Headers({ origin: TRUSTED_ORIGIN, cookie })
    const response = await app.request(
      `/v1/clinics/${CLINIC_A}/waiting-room/stream?branchId=${branchId}&date=${DATE}`,
      { headers },
    )
    return response
  }

  beforeAll(async () => {
    testDb = await createTestDatabase()
    app = createApp({
      logger: () => {},
      auth: { database: testDb.database, config: authConfig },
      mountFeatures: (instance) =>
        registerScheduling(instance, {
          localAttachmentStorage: false,
          auth: { database: testDb.database, config: authConfig },
          appointments: {
            clock: () => new Date("2026-12-23T06:30:00.000Z"),
            bookingCode: () => BOOKING_CODE,
          },
          waitingRoom: {
            clock: () => fakeNow,
            delay: fakeDelay,
            maxOpenStreams: 10,
          },
        }),
    })
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      const people = [
        ["owner-a", "مالك أ"],
        ["secretary-a", "سكرتير أ"],
        ["doctor-a", "طبيب أ"],
        ["owner-b", "مالك ب"],
      ] as const
      for (const [local, name] of people) {
        const identity = await createIdentity(tx, authConfig, {
          name,
          email: email(`lane-${local}`),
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

  it("seeds two clinics, staff memberships, a provider and a patient", async () => {
    for (const [clinicId, name, slug] of [
      [CLINIC_A, "عيادة أ", "lane-a"],
      [CLINIC_B, "عيادة ب", "lane-b"],
    ] as const) {
      await testDb.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", clinicId)
        await tx.orm.insert(clinics).values({ id: clinicId, name, slug })
      })
    }
    await asClinic(CLINIC_A, async (tx) => {
      await tx.orm.insert(memberships).values([
        {
          id: id(0x1f01),
          clinicId: CLINIC_A,
          userId: userIds["owner-a"] ?? "",
          role: "owner",
        },
        {
          id: id(0x1f02),
          clinicId: CLINIC_A,
          userId: userIds["secretary-a"] ?? "",
          role: "secretary",
        },
        {
          id: id(0x1f03),
          clinicId: CLINIC_A,
          userId: userIds["doctor-a"] ?? "",
          role: "doctor",
        },
      ])
      await tx.orm
        .insert(branches)
        .values({ id: BRANCH_A, clinicId: CLINIC_A, name: "فرع أ" })
      await tx.orm.insert(providers).values({
        id: PROVIDER_A,
        clinicId: CLINIC_A,
        userId: userIds["doctor-a"] ?? "",
        displayName: "طبيب",
      })
      await tx.orm.insert(services).values({
        id: SERVICE_A,
        clinicId: CLINIC_A,
        nameAr: "كشف",
        kind: "consultation",
        durationMin: 15,
        pricePiastres: 10000,
      })
      await tx.orm.insert(patients).values({
        id: PATIENT_A,
        clinicId: CLINIC_A,
        fullName: "مريض تجريبي",
        fullNameNormalized: "مريض تجريبي",
        sex: "unknown",
      })
    })
    await asClinic(CLINIC_B, async (tx) => {
      await tx.orm.insert(memberships).values({
        id: id(0x1f04),
        clinicId: CLINIC_B,
        userId: userIds["owner-b"] ?? "",
        role: "owner",
      })
    })
  })

  it("owner creates Wednesday hours and the secretary sees the real slots", async () => {
    const created = await call(
      "POST",
      `/v1/clinics/${CLINIC_A}/schedules`,
      cookies["owner-a"] ?? "",
      {
        providerId: PROVIDER_A,
        branchId: BRANCH_A,
        weekday: 3,
        startTime: "09:00",
        endTime: "09:45",
        slotMin: 15,
      },
    )
    expect(created.status).toBe(201)

    const slots = await call(
      "GET",
      `/v1/clinics/${CLINIC_A}/appointment-slots?${DAY_QUERY}`,
      cookies["secretary-a"] ?? "",
    )
    expect(slots.status).toBe(200)
    const body = (await slots.json()) as { data: { startsAt: string }[] }
    expect(body.data.map((slot) => slot.startsAt)).toEqual([
      SLOT_0700,
      SLOT_0715,
      SLOT_0730,
    ])
  })

  it("secretary books 07:00Z, the patient is arrived, and the waiting stream shows position 1", async () => {
    const booked = await call(
      "POST",
      `/v1/clinics/${CLINIC_A}/appointments`,
      cookies["secretary-a"] ?? "",
      {
        patientId: PATIENT_A,
        providerId: PROVIDER_A,
        branchId: BRANCH_A,
        serviceId: SERVICE_A,
        roomId: null,
        startsAt: SLOT_0700,
        source: "phone",
      },
    )
    expect(booked.status).toBe(201)
    const appointment = (await booked.json()) as { data: { id: Id } }

    const arrived = await call(
      "PATCH",
      `/v1/clinics/${CLINIC_A}/appointments/${appointment.data.id}`,
      cookies["secretary-a"] ?? "",
      {
        action: "transition",
        status: "arrived",
      },
    )
    if (arrived.status !== 200) throw new Error(await arrived.text())

    const response = await openStream(cookies["secretary-a"] ?? "")
    expect(response.status).toBe(200)
    const reader = response.body?.getReader()
    if (reader === undefined) throw new Error("missing stream body")
    expect(await nextSnapshot(reader)).toEqual({
      data: [{ position: 1, bookingCode: BOOKING_CODE, status: "arrived" }],
    })
    await reader.cancel()
  })

  it("the provider's doctor completes the visit and the stream empties", async () => {
    const list = await call(
      "GET",
      `/v1/clinics/${CLINIC_A}/appointments?date=${DATE}&branchId=${BRANCH_A}&page=1&pageSize=10`,
      cookies["doctor-a"] ?? "",
    )
    expect(list.status).toBe(200)
    const page = (await list.json()) as { data: { id: Id; status: string }[] }
    const appointmentId = page.data[0]?.id
    if (appointmentId === undefined) throw new Error("no appointment listed")

    const response = await openStream(cookies["doctor-a"] ?? "")
    const reader = response.body?.getReader()
    if (reader === undefined) throw new Error("missing stream body")
    await nextSnapshot(reader)

    for (const status of ["in_room", "done"] as const) {
      const patched = await call(
        "PATCH",
        `/v1/clinics/${CLINIC_A}/appointments/${appointmentId}`,
        cookies["doctor-a"] ?? "",
        {
          action: "transition",
          status,
        },
      )
      if (patched.status !== 200) throw new Error(await patched.text())
    }
    expect(await nextSnapshot(reader)).toEqual({ data: [] })
    await reader.cancel()
  })

  it("another clinic cannot listen to clinic A's branch", async () => {
    const response = await openStream(cookies["owner-b"] ?? "")
    expect(response.status).toBe(403)
  })

  it("default createApp mounts the scheduling routes when auth is configured", async () => {
    const defaultApp = createApp({
      logger: () => {},
      auth: { database: testDb.database, config: authConfig },
    })
    const response = await defaultApp.request(
      `/v1/clinics/${CLINIC_A}/appointment-options`,
    )
    expect(response.status).not.toBe(404)
  })
})
