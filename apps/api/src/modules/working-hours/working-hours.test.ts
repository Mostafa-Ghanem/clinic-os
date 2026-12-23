import type { Transaction } from "@clinic-os/db/db"
import { auditLog } from "@clinic-os/db/schema/audit"
import { branches, clinics } from "@clinic-os/db/schema/locations"
import { patients } from "@clinic-os/db/schema/patients"
import { appointments } from "@clinic-os/db/schema/scheduling"
import { services } from "@clinic-os/db/schema/services"
import { memberships, providers } from "@clinic-os/db/schema/staff"
import { createTestDatabase, type TestDatabase } from "@clinic-os/db/test"
import { idSchema } from "@clinic-os/shared/base"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { createApp } from "../../app.ts"
import { type AuthConfig, createIdentity, signIn } from "../auth/instance.ts"
import { registerWorkingHoursRoutes } from "./routes.ts"

const CLINIC_A = "018f0f0f-0000-7000-8000-00000000b001"
const CLINIC_B = "018f0f0f-0000-7000-8000-00000000b002"
const BRANCH_A1 = "018f0f0f-0000-7000-8000-00000000b101"
const BRANCH_A2 = "018f0f0f-0000-7000-8000-00000000b102"
const BRANCH_B1 = "018f0f0f-0000-7000-8000-00000000b103"
const PROVIDER_A = "018f0f0f-0000-7000-8000-00000000b201"
const PROVIDER_B = "018f0f0f-0000-7000-8000-00000000b202"
const PATIENT_A = "018f0f0f-0000-7000-8000-00000000b301"
const SERVICE_A = "018f0f0f-0000-7000-8000-00000000b401"
const TRUSTED_ORIGIN = "https://clinic.example.test"
const PASSWORD = "Synthetic-hours-password-123"
const authConfig: AuthConfig = {
  trustedOrigin: TRUSTED_ORIGIN,
  secret: "synthetic-hours-secret-with-32-characters",
}
const email = (local: string) =>
  `${local}${String.fromCharCode(64)}example.test`
const isPostgresMode =
  process.env.CLINIC_DB_MODE?.trim() === "postgres" ||
  Boolean(process.env.CLINIC_TEST_ADMIN_URL?.trim())

const SCHEDULES_A = `/v1/clinics/${CLINIC_A}/schedules`
const EXCEPTIONS_A = `/v1/clinics/${CLINIC_A}/schedule-exceptions`
const WEDNESDAY = 3
const THURSDAY = 4
const FRIDAY = 5
const DAY_OFF = "2026-12-23" // Wednesday in Africa/Cairo
const DAY_BOOKED = "2026-12-24" // Thursday in Africa/Cairo

function toCookieHeader(setCookies: readonly string[]): string {
  return setCookies
    .map((cookie) => cookie.split(";", 1)[0] ?? "")
    .filter((pair) => pair.length > 0)
    .join("; ")
}

interface SendOptions {
  readonly method?: string
  readonly cookie?: string | undefined
  readonly origin?: string
  readonly body?: unknown
}

describe("working hours HTTP routes", () => {
  let testDb: TestDatabase
  let app: ReturnType<typeof createApp>
  const cookies: Partial<
    Record<"owner" | "secretary" | "doctor" | "ownerB", string>
  > = {}
  let firstScheduleId = ""

  function send(path: string, options: SendOptions = {}): Promise<Response> {
    const headers = new Headers({ origin: options.origin ?? TRUSTED_ORIGIN })
    if (options.cookie !== undefined) headers.set("cookie", options.cookie)
    if (options.body !== undefined)
      headers.set("content-type", "application/json")
    return Promise.resolve(
      app.request(path, {
        method: options.method ?? "GET",
        headers,
        ...(options.body === undefined
          ? {}
          : { body: JSON.stringify(options.body) }),
      }),
    )
  }

  async function seed(
    clinicId: string,
    work: (tx: Transaction) => Promise<void>,
  ): Promise<void> {
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", clinicId)
      await work(tx)
    })
  }

  async function auditRows(clinicId: string) {
    let rows: { entity: string; action: string; diffJson: unknown }[] = []
    await seed(clinicId, async (tx) => {
      rows = await tx.orm
        .select({
          entity: auditLog.entity,
          action: auditLog.action,
          diffJson: auditLog.diffJson,
        })
        .from(auditLog)
    })
    return rows
  }

  beforeAll(async () => {
    testDb = await createTestDatabase()
    app = createApp({
      logger: () => {},
      mountFeatures: (instance) =>
        registerWorkingHoursRoutes(instance, {
          database: testDb.database,
          config: authConfig,
        }),
    })

    const people = [
      { key: "owner" as const, name: "مالك أ" },
      { key: "secretary" as const, name: "سكرتيرة أ" },
      { key: "doctor" as const, name: "طبيب أ" },
      { key: "ownerB" as const, name: "مالك ب" },
    ]
    const identities = await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      const created: { key: string; id: string; email: string }[] = []
      for (const person of people) {
        const identity = await createIdentity(tx, authConfig, {
          name: person.name,
          email: email(`hours-${person.key}`),
          password: PASSWORD,
        })
        created.push({
          key: person.key,
          id: identity.id,
          email: identity.email,
        })
      }
      return created
    })
    const headers = new Headers({ origin: TRUSTED_ORIGIN })
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      for (const identity of identities) {
        const signed = await signIn(
          tx,
          authConfig,
          { email: identity.email, password: PASSWORD },
          headers,
        )
        cookies[identity.key as keyof typeof cookies] = toCookieHeader(
          signed.cookies,
        )
      }
    })
    const userId = (key: string): string => {
      const found = identities.find((identity) => identity.key === key)
      if (found === undefined) throw new Error(`missing identity ${key}`)
      return found.id
    }

    await seed(CLINIC_A, async (tx) => {
      await tx.orm
        .insert(clinics)
        .values({ id: CLINIC_A, name: "عيادة تجريبية أ", slug: "hours-demo-a" })
    })
    await seed(CLINIC_B, async (tx) => {
      await tx.orm
        .insert(clinics)
        .values({ id: CLINIC_B, name: "عيادة تجريبية ب", slug: "hours-demo-b" })
    })
    await seed(CLINIC_A, async (tx) => {
      await tx.orm.insert(branches).values([
        { id: BRANCH_A1, clinicId: CLINIC_A, name: "الفرع الأول" },
        { id: BRANCH_A2, clinicId: CLINIC_A, name: "الفرع الثاني" },
      ])
      await tx.orm.insert(memberships).values([
        {
          id: "018f0f0f-0000-7000-8000-00000000b501",
          clinicId: CLINIC_A,
          userId: userId("owner"),
          role: "owner",
        },
        {
          id: "018f0f0f-0000-7000-8000-00000000b502",
          clinicId: CLINIC_A,
          userId: userId("secretary"),
          role: "secretary",
        },
        {
          id: "018f0f0f-0000-7000-8000-00000000b503",
          clinicId: CLINIC_A,
          userId: userId("doctor"),
          role: "doctor",
        },
      ])
      await tx.orm.insert(providers).values({
        id: PROVIDER_A,
        clinicId: CLINIC_A,
        userId: userId("doctor"),
        displayName: "طبيب تجريبي أ",
      })
      await tx.orm.insert(patients).values({
        id: PATIENT_A,
        clinicId: CLINIC_A,
        fullName: "مريض تجريبي أ",
        fullNameNormalized: "مريض تجريبي ا",
        sex: "unknown",
      })
      await tx.orm.insert(services).values({
        id: SERVICE_A,
        clinicId: CLINIC_A,
        nameAr: "كشف تجريبي",
        kind: "consultation",
        durationMin: 30,
        pricePiastres: 10000,
      })
    })
    await seed(CLINIC_B, async (tx) => {
      await tx.orm
        .insert(branches)
        .values({ id: BRANCH_B1, clinicId: CLINIC_B, name: "فرع ب" })
      await tx.orm.insert(memberships).values({
        id: "018f0f0f-0000-7000-8000-00000000b504",
        clinicId: CLINIC_B,
        userId: userId("ownerB"),
        role: "owner",
      })
      await tx.orm.insert(providers).values({
        id: PROVIDER_B,
        clinicId: CLINIC_B,
        userId: userId("ownerB"),
        displayName: "طبيب تجريبي ب",
      })
    })
  })

  afterAll(async () => {
    await testDb.close()
  })

  it("rejects anonymous, secretary and wrong-origin requests", async () => {
    expect((await send(SCHEDULES_A)).status).toBe(401)
    expect(
      (await send(SCHEDULES_A, { cookie: cookies.secretary })).status,
    ).toBe(403)
    expect(
      (
        await send(SCHEDULES_A, {
          method: "POST",
          cookie: cookies.secretary,
          body: {
            providerId: PROVIDER_A,
            branchId: BRANCH_A1,
            weekday: WEDNESDAY,
            startTime: "09:00",
            endTime: "10:00",
            slotMin: 15,
          },
        })
      ).status,
    ).toBe(403)
    expect(
      (
        await send(SCHEDULES_A, {
          method: "POST",
          cookie: cookies.owner,
          origin: "https://evil.example.test",
          body: {
            providerId: PROVIDER_A,
            branchId: BRANCH_A1,
            weekday: WEDNESDAY,
            startTime: "09:00",
            endTime: "10:00",
            slotMin: 15,
          },
        })
      ).status,
    ).toBe(403)
  })

  it("creates a Wednesday 09:00–10:00 grid-15 rule", async () => {
    const created = await send(SCHEDULES_A, {
      method: "POST",
      cookie: cookies.owner,
      body: {
        providerId: PROVIDER_A,
        branchId: BRANCH_A1,
        weekday: WEDNESDAY,
        startTime: "09:00",
        endTime: "10:00",
        slotMin: 15,
      },
    })
    expect(created.status).toBe(201)
    expect(created.headers.get("location")).toMatch(/\/schedules\//)
    const body = (await created.json()) as {
      data: { id: string; startTime: string; endTime: string }
    }
    firstScheduleId = idSchema.parse(body.data.id)
    expect(body.data).toMatchObject({ startTime: "09:00", endTime: "10:00" })
  })

  it("rejects overlaps in the same and in a second branch, accepts touching", async () => {
    const overlapSame = await send(SCHEDULES_A, {
      method: "POST",
      cookie: cookies.owner,
      body: {
        providerId: PROVIDER_A,
        branchId: BRANCH_A1,
        weekday: WEDNESDAY,
        startTime: "09:30",
        endTime: "11:00",
        slotMin: 15,
      },
    })
    expect(overlapSame.status).toBe(409)

    const overlapOther = await send(SCHEDULES_A, {
      method: "POST",
      cookie: cookies.owner,
      body: {
        providerId: PROVIDER_A,
        branchId: BRANCH_A2,
        weekday: WEDNESDAY,
        startTime: "09:30",
        endTime: "11:00",
        slotMin: 15,
      },
    })
    expect(overlapOther.status).toBe(409)

    const touching = await send(SCHEDULES_A, {
      method: "POST",
      cookie: cookies.owner,
      body: {
        providerId: PROVIDER_A,
        branchId: BRANCH_A1,
        weekday: WEDNESDAY,
        startTime: "10:00",
        endTime: "11:00",
        slotMin: 15,
      },
    })
    expect(touching.status).toBe(201)
  })

  it("validates exception shapes and rejects a repeated off", async () => {
    const offWithTimes = await send(EXCEPTIONS_A, {
      method: "POST",
      cookie: cookies.owner,
      body: {
        providerId: PROVIDER_A,
        branchId: BRANCH_A1,
        date: DAY_OFF,
        kind: "off",
        startTime: "09:00",
      },
    })
    expect(offWithTimes.status).toBe(400)

    const extraWithoutEnd = await send(EXCEPTIONS_A, {
      method: "POST",
      cookie: cookies.owner,
      body: {
        providerId: PROVIDER_A,
        branchId: BRANCH_A1,
        date: DAY_OFF,
        kind: "extra",
        startTime: "09:00",
      },
    })
    expect(extraWithoutEnd.status).toBe(400)

    const off = await send(EXCEPTIONS_A, {
      method: "POST",
      cookie: cookies.owner,
      body: {
        providerId: PROVIDER_A,
        branchId: BRANCH_A1,
        date: DAY_OFF,
        kind: "off",
        reason: "إجازة تجريبية",
      },
    })
    expect(off.status).toBe(201)
    expect(await off.json()).toMatchObject({
      data: { kind: "off" },
      bookedCount: 0,
    })

    const repeated = await send(EXCEPTIONS_A, {
      method: "POST",
      cookie: cookies.owner,
      body: {
        providerId: PROVIDER_A,
        branchId: BRANCH_A1,
        date: DAY_OFF,
        kind: "off",
      },
    })
    expect(repeated.status).toBe(409)
  })

  it("rejects extra overlaps across branches and accepts 24:00 and touching ends", async () => {
    const extra = (
      branchId: string,
      startTime: string,
      endTime: string,
      date = DAY_OFF,
    ) => ({
      providerId: PROVIDER_A,
      branchId,
      date,
      kind: "extra",
      startTime,
      endTime,
    })
    const first = await send(EXCEPTIONS_A, {
      method: "POST",
      cookie: cookies.owner,
      body: extra(BRANCH_A1, "10:00", "11:00"),
    })
    expect(first.status).toBe(201)

    const overlapOtherBranch = await send(EXCEPTIONS_A, {
      method: "POST",
      cookie: cookies.owner,
      body: extra(BRANCH_A2, "10:30", "11:30"),
    })
    expect(overlapOtherBranch.status).toBe(409)

    const touching = await send(EXCEPTIONS_A, {
      method: "POST",
      cookie: cookies.owner,
      body: extra(BRANCH_A2, "11:00", "12:00"),
    })
    expect(touching.status).toBe(201)

    const lateEnd = await send(EXCEPTIONS_A, {
      method: "POST",
      cookie: cookies.owner,
      body: extra(BRANCH_A1, "22:00", "24:00", "2026-12-25"),
    })
    expect(lateEnd.status).toBe(201)
  })

  it("accepts a 22:00–24:00 rule and a Thursday 00:00–02:00 rule", async () => {
    const late = await send(SCHEDULES_A, {
      method: "POST",
      cookie: cookies.owner,
      body: {
        providerId: PROVIDER_A,
        branchId: BRANCH_A1,
        weekday: WEDNESDAY,
        startTime: "22:00",
        endTime: "24:00",
        slotMin: 30,
      },
    })
    expect(late.status).toBe(201)
    const early = await send(SCHEDULES_A, {
      method: "POST",
      cookie: cookies.owner,
      body: {
        providerId: PROVIDER_A,
        branchId: BRANCH_A1,
        weekday: THURSDAY,
        startTime: "00:00",
        endTime: "02:00",
        slotMin: 30,
      },
    })
    expect(early.status).toBe(201)
  })

  it("edits a rule, skips identical patches, rejects identity changes, and soft-deletes", async () => {
    const path = `${SCHEDULES_A}/${firstScheduleId}`
    const edited = await send(path, {
      method: "PATCH",
      cookie: cookies.owner,
      body: {
        providerId: PROVIDER_A,
        branchId: BRANCH_A1,
        weekday: WEDNESDAY,
        startTime: "09:00",
        endTime: "10:00",
        slotMin: 30,
      },
    })
    expect(edited.status).toBe(200)
    expect(await edited.json()).toMatchObject({ data: { slotMin: 30 } })

    const before = (await auditRows(CLINIC_A)).length
    const identical = await send(path, {
      method: "PATCH",
      cookie: cookies.owner,
      body: {
        providerId: PROVIDER_A,
        branchId: BRANCH_A1,
        weekday: WEDNESDAY,
        startTime: "09:00",
        endTime: "10:00",
        slotMin: 30,
      },
    })
    expect(identical.status).toBe(200)
    expect((await auditRows(CLINIC_A)).length).toBe(before)

    const moved = await send(path, {
      method: "PATCH",
      cookie: cookies.owner,
      body: {
        providerId: PROVIDER_A,
        branchId: BRANCH_A2,
        weekday: WEDNESDAY,
        startTime: "09:00",
        endTime: "10:00",
        slotMin: 30,
      },
    })
    expect(moved.status).toBe(400)

    const removed = await send(path, {
      method: "DELETE",
      cookie: cookies.owner,
    })
    expect(removed.status).toBe(204)
    const listed = (await (
      await send(SCHEDULES_A, { cookie: cookies.owner })
    ).json()) as {
      data: { id: string }[]
    }
    expect(listed.data.map((row) => row.id)).not.toContain(firstScheduleId)
    expect(
      (await send(path, { method: "DELETE", cookie: cookies.owner })).status,
    ).toBe(404)
  })

  it("returns 404 for a foreign provider or branch", async () => {
    const foreignProvider = await send(SCHEDULES_A, {
      method: "POST",
      cookie: cookies.owner,
      body: {
        providerId: PROVIDER_B,
        branchId: BRANCH_A1,
        weekday: FRIDAY,
        startTime: "09:00",
        endTime: "10:00",
        slotMin: 15,
      },
    })
    expect(foreignProvider.status).toBe(404)
    const foreignBranch = await send(SCHEDULES_A, {
      method: "POST",
      cookie: cookies.owner,
      body: {
        providerId: PROVIDER_A,
        branchId: BRANCH_B1,
        weekday: FRIDAY,
        startTime: "09:00",
        endTime: "10:00",
        slotMin: 15,
      },
    })
    expect(foreignBranch.status).toBe(404)
  })

  it("counts only booked or confirmed visits when an off exception is created", async () => {
    await seed(CLINIC_A, async (tx) => {
      await tx.orm.insert(appointments).values([
        {
          id: "018f0f0f-0000-7000-8000-00000000b601",
          clinicId: CLINIC_A,
          patientId: PATIENT_A,
          providerId: PROVIDER_A,
          serviceId: SERVICE_A,
          branchId: BRANCH_A1,
          startsAt: "2026-12-24T08:00:00.000Z",
          endsAt: "2026-12-24T08:30:00.000Z",
          status: "booked",
          source: "phone",
          bookingCode: "BOOKBOOKED01",
        },
        {
          id: "018f0f0f-0000-7000-8000-00000000b602",
          clinicId: CLINIC_A,
          patientId: PATIENT_A,
          providerId: PROVIDER_A,
          serviceId: SERVICE_A,
          branchId: BRANCH_A1,
          startsAt: "2026-12-24T09:00:00.000Z",
          endsAt: "2026-12-24T09:30:00.000Z",
          status: "cancelled",
          source: "phone",
          bookingCode: "BOOKCANCEL01",
        },
      ])
    })
    const off = await send(EXCEPTIONS_A, {
      method: "POST",
      cookie: cookies.owner,
      body: {
        providerId: PROVIDER_A,
        branchId: BRANCH_A1,
        date: DAY_BOOKED,
        kind: "off",
      },
    })
    expect(off.status).toBe(201)
    expect(await off.json()).toMatchObject({ bookedCount: 1 })
  })

  it("writes one audit row per real mutation with field names only", async () => {
    const rows = await auditRows(CLINIC_A)
    expect(rows.length).toBeGreaterThan(0)
    for (const row of rows) {
      expect(["schedule", "schedule_exception"]).toContain(row.entity)
      expect(Object.keys(row.diffJson as object)).toEqual(["fields"])
    }
  })

  it.skipIf(!isPostgresMode)(
    "serializes two overlapping creates for one provider on separate PostgreSQL connections",
    async () => {
      const body = (startTime: string, endTime: string, branchId: string) => ({
        providerId: PROVIDER_A,
        branchId,
        weekday: FRIDAY,
        startTime,
        endTime,
        slotMin: 15,
      })
      const [first, second] = await Promise.all([
        send(SCHEDULES_A, {
          method: "POST",
          cookie: cookies.owner,
          body: body("13:00", "14:00", BRANCH_A1),
        }),
        send(SCHEDULES_A, {
          method: "POST",
          cookie: cookies.owner,
          body: body("13:30", "14:30", BRANCH_A2),
        }),
      ])
      expect([first.status, second.status].sort()).toEqual([201, 409])
    },
  )
})
