import { branches, clinics } from "@clinic-os/db/schema/locations"
import { patients } from "@clinic-os/db/schema/patients"
import { schedules } from "@clinic-os/db/schema/scheduling"
import { services } from "@clinic-os/db/schema/services"
import { memberships, providers } from "@clinic-os/db/schema/staff"
import { createTestDatabase, type TestDatabase } from "@clinic-os/db/test"
import { patientVisitsSchema } from "@clinic-os/shared/appointments"
import { requestIdSchema } from "@clinic-os/shared/base"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { createApp } from "../../app.ts"
import { type AuthConfig, createIdentity, signIn } from "../auth/instance.ts"
import { registerAppointmentRoutes } from "./routes.ts"

const CLINIC_A = "018f0f0f-0000-7000-8000-00000000d001"
const CLINIC_B = "018f0f0f-0000-7000-8000-00000000d002"
const PROV_A_DOC = "018f0f0f-0000-7000-8000-00000000d301"
const PROV_A_OTHER = "018f0f0f-0000-7000-8000-00000000d302"
const BRANCH_A = "018f0f0f-0000-7000-8000-00000000d401"
const BRANCH_A2 = "018f0f0f-0000-7000-8000-00000000d402"
const SERVICE_A = "018f0f0f-0000-7000-8000-00000000d601"
const SCHED_A = "018f0f0f-0000-7000-8000-00000000d701"
const SCHED_A2 = "018f0f0f-0000-7000-8000-00000000d702"
const PATIENT_A = "018f0f0f-0000-7000-8000-00000000d801"

const TRUSTED_ORIGIN = "https://clinic.example.test"
const PASSWORD = "Synthetic-appt-password-123"
const authConfig: AuthConfig = {
  trustedOrigin: TRUSTED_ORIGIN,
  secret: "synthetic-appt-secret-with-32-characters",
}
const email = (local: string) =>
  `${local}${String.fromCharCode(64)}example.test`

function toCookieHeader(setCookies: readonly string[]): string {
  return setCookies
    .map((cookie) => cookie.split(";", 1)[0] ?? "")
    .filter((pair) => pair.length > 0)
    .join("; ")
}

function makeIdGenerator() {
  let n = 0x2000
  return () => {
    n += 1
    return `018f0f0f-0000-7000-8000-${n.toString(16).padStart(12, "0")}`
  }
}

describe("appointments HTTP routes", () => {
  let testDb: TestDatabase
  let app: ReturnType<typeof createApp>
  const nowIso = "2026-01-07T06:00:00.000Z"
  let ownerACookie: string
  let secACookie: string
  let docACookie: string
  let nurseACookie: string
  let accACookie: string
  let ownerBCookie: string
  let createdId: string

  function send(
    path: string,
    options: {
      readonly method?: string
      readonly cookie?: string
      readonly origin?: string
      readonly body?: unknown
    } = {},
  ) {
    const headers = new Headers({ origin: options.origin ?? TRUSTED_ORIGIN })
    if (options.cookie !== undefined) headers.set("cookie", options.cookie)
    if (options.body !== undefined) {
      headers.set("content-type", "application/json")
    }
    return app.request(path, {
      method: options.method ?? "GET",
      headers,
      ...(options.body === undefined
        ? {}
        : { body: JSON.stringify(options.body) }),
    })
  }

  beforeAll(async () => {
    testDb = await createTestDatabase()
    app = createApp({
      logger: () => {},
      mountFeatures: (target) => {
        registerAppointmentRoutes(target, {
          database: testDb.database,
          config: authConfig,
          clock: () => new Date(nowIso),
          newId: makeIdGenerator(),
          bookingCode: () => "ABCD0123EF45",
        })
      },
    })

    const identities = await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      return [
        await createIdentity(tx, authConfig, {
          name: "مالك أ",
          email: email("appt-owner-a"),
          password: PASSWORD,
        }),
        await createIdentity(tx, authConfig, {
          name: "سكرتيرة أ",
          email: email("appt-sec-a"),
          password: PASSWORD,
        }),
        await createIdentity(tx, authConfig, {
          name: "طبيب أ",
          email: email("appt-doc-a"),
          password: PASSWORD,
        }),
        await createIdentity(tx, authConfig, {
          name: "تمريض أ",
          email: email("appt-nurse-a"),
          password: PASSWORD,
        }),
        await createIdentity(tx, authConfig, {
          name: "محاسب أ",
          email: email("appt-acc-a"),
          password: PASSWORD,
        }),
        await createIdentity(tx, authConfig, {
          name: "مالك ب",
          email: email("appt-owner-b"),
          password: PASSWORD,
        }),
      ]
    })

    const [ownerA, secA, docA, nurseA, accA, ownerB] = identities
    if (!ownerA || !secA || !docA || !nurseA || !accA || !ownerB) {
      throw new Error("Missing synthetic identities")
    }

    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_A)
      await tx.orm.insert(clinics).values({
        id: CLINIC_A,
        name: "عيادة أ",
        slug: "appt-a",
      })
      await tx.orm.insert(memberships).values([
        {
          id: "018f0f0f-0000-7000-8000-00000000d201",
          clinicId: CLINIC_A,
          userId: ownerA.id,
          role: "owner",
        },
        {
          id: "018f0f0f-0000-7000-8000-00000000d202",
          clinicId: CLINIC_A,
          userId: secA.id,
          role: "secretary",
        },
        {
          id: "018f0f0f-0000-7000-8000-00000000d203",
          clinicId: CLINIC_A,
          userId: docA.id,
          role: "doctor",
        },
        {
          id: "018f0f0f-0000-7000-8000-00000000d204",
          clinicId: CLINIC_A,
          userId: nurseA.id,
          role: "nurse",
        },
        {
          id: "018f0f0f-0000-7000-8000-00000000d205",
          clinicId: CLINIC_A,
          userId: accA.id,
          role: "accountant",
        },
      ])
      await tx.orm.insert(providers).values([
        {
          id: PROV_A_DOC,
          clinicId: CLINIC_A,
          userId: docA.id,
          displayName: "د. أ",
        },
        {
          id: PROV_A_OTHER,
          clinicId: CLINIC_A,
          userId: ownerA.id,
          displayName: "د. مالك",
        },
      ])
      await tx.orm.insert(branches).values([
        {
          id: BRANCH_A,
          clinicId: CLINIC_A,
          name: "فرع أ",
        },
        {
          id: BRANCH_A2,
          clinicId: CLINIC_A,
          name: "فرع أ٢",
        },
      ])
      await tx.orm.insert(services).values({
        id: SERVICE_A,
        clinicId: CLINIC_A,
        nameAr: "كشف",
        nameEn: "Consult",
        kind: "consultation",
        durationMin: 30,
        pricePiastres: 10000,
      })
      await tx.orm.insert(schedules).values([
        {
          id: SCHED_A,
          clinicId: CLINIC_A,
          providerId: PROV_A_DOC,
          branchId: BRANCH_A,
          weekday: 3,
          startTime: "09:00",
          endTime: "10:00",
          slotMin: 15,
        },
        {
          id: SCHED_A2,
          clinicId: CLINIC_A,
          providerId: PROV_A_DOC,
          branchId: BRANCH_A2,
          weekday: 3,
          startTime: "09:00",
          endTime: "10:00",
          slotMin: 15,
        },
      ])
      await tx.orm.insert(patients).values({
        id: PATIENT_A,
        clinicId: CLINIC_A,
        fullName: "مريض أ",
        fullNameNormalized: "مريض ا",
        sex: "unknown",
      })
    })

    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_B)
      await tx.orm.insert(clinics).values({
        id: CLINIC_B,
        name: "عيادة ب",
        slug: "appt-b",
      })
      await tx.orm.insert(memberships).values({
        id: "018f0f0f-0000-7000-8000-00000000d206",
        clinicId: CLINIC_B,
        userId: ownerB.id,
        role: "owner",
      })
    })

    const cookies = await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      const sign = async (local: string) =>
        toCookieHeader(
          (
            await signIn(
              tx,
              authConfig,
              {
                email: email(local),
                password: PASSWORD,
              },
              new Headers(),
            )
          ).cookies,
        )
      return [
        await sign("appt-owner-a"),
        await sign("appt-sec-a"),
        await sign("appt-doc-a"),
        await sign("appt-nurse-a"),
        await sign("appt-acc-a"),
        await sign("appt-owner-b"),
      ]
    })
    ;[
      ownerACookie,
      secACookie,
      docACookie,
      nurseACookie,
      accACookie,
      ownerBCookie,
    ] = cookies as [string, string, string, string, string, string]
  })

  afterAll(async () => {
    await testDb.close()
  })

  it("enforces auth, RBAC, Origin, query validation, and doctor slot read", async () => {
    const anon = await send(
      `/v1/clinics/${CLINIC_A}/appointments?date=2026-01-07`,
    )
    expect(anon.status).toBe(401)
    expect(anon.headers.get("cache-control")).toBe("no-store")
    expect(
      requestIdSchema.safeParse(anon.headers.get("x-request-id")).success,
    ).toBe(true)

    const acc = await send(
      `/v1/clinics/${CLINIC_A}/appointments?date=2026-01-07`,
      { cookie: accACookie },
    )
    expect(acc.status).toBe(403)

    const docSlots = await send(
      `/v1/clinics/${CLINIC_A}/appointment-slots?date=2026-01-07&branchId=${BRANCH_A}&providerId=${PROV_A_DOC}&serviceId=${SERVICE_A}`,
      { cookie: docACookie },
    )
    expect(docSlots.status).toBe(200)
    const slotsBody = (await docSlots.json()) as {
      data: Array<{ startsAt: string }>
    }
    expect(slotsBody.data.map((s) => s.startsAt)).toEqual([
      "2026-01-07T07:00:00.000Z",
      "2026-01-07T07:15:00.000Z",
      "2026-01-07T07:30:00.000Z",
    ])

    const docPost = await send(`/v1/clinics/${CLINIC_A}/appointments`, {
      method: "POST",
      cookie: docACookie,
      body: {
        patientId: PATIENT_A,
        providerId: PROV_A_DOC,
        branchId: BRANCH_A,
        serviceId: SERVICE_A,
        startsAt: "2026-01-07T07:00:00.000Z",
        source: "phone",
      },
    })
    expect(docPost.status).toBe(403)

    const badOrigin = await send(`/v1/clinics/${CLINIC_A}/appointments`, {
      method: "POST",
      cookie: secACookie,
      origin: "https://evil.example.test",
      body: {},
    })
    expect(badOrigin.status).toBe(403)

    const badDate = await send(
      `/v1/clinics/${CLINIC_A}/appointments?date=not-a-date`,
      { cookie: secACookie },
    )
    expect(badDate.status).toBe(400)

    const dupDate = await send(
      `/v1/clinics/${CLINIC_A}/appointments?date=2026-01-07&date=2026-01-08`,
      { cookie: secACookie },
    )
    expect(dupDate.status).toBe(400)
  })

  it("books, rejects duplicates and online source, enforces tenant isolation, and restricts doctor/nurse PATCH", async () => {
    const onlinePost = await send(`/v1/clinics/${CLINIC_A}/appointments`, {
      method: "POST",
      cookie: secACookie,
      body: {
        patientId: PATIENT_A,
        providerId: PROV_A_DOC,
        branchId: BRANCH_A,
        serviceId: SERVICE_A,
        startsAt: "2026-01-07T07:00:00.000Z",
        source: "online",
      },
    })
    expect(onlinePost.status).toBe(400)

    const createdRes = await send(`/v1/clinics/${CLINIC_A}/appointments`, {
      method: "POST",
      cookie: secACookie,
      body: {
        patientId: PATIENT_A,
        providerId: PROV_A_DOC,
        branchId: BRANCH_A,
        serviceId: SERVICE_A,
        startsAt: "2026-01-07T07:00:00.000Z",
        source: "phone",
      },
    })
    expect(createdRes.status).toBe(201)
    expect(createdRes.headers.get("cache-control")).toBe("no-store")
    const createdBody = (await createdRes.json()) as {
      data: { id: string; startsAt: string; endsAt: string }
    }
    createdId = createdBody.data.id
    expect(createdRes.headers.get("location")).toBe(
      `/v1/clinics/${CLINIC_A}/appointments/${createdId}`,
    )
    expect(createdBody.data.startsAt).toBe("2026-01-07T07:00:00.000Z")
    expect(createdBody.data.endsAt).toBe("2026-01-07T07:30:00.000Z")

    const listRes = await send(
      `/v1/clinics/${CLINIC_A}/appointments?date=2026-01-07`,
      { cookie: secACookie },
    )
    expect(listRes.status).toBe(200)
    const listBody = (await listRes.json()) as { total: number }
    expect(listBody.total).toBe(1)

    // B to A clinic -> 403; B own scope with A id -> 404
    const bToA = await send(
      `/v1/clinics/${CLINIC_A}/appointments/${createdId}`,
      { cookie: ownerBCookie },
    )
    expect(bToA.status).toBe(403)

    const bOwnAId = await send(
      `/v1/clinics/${CLINIC_B}/appointments/${createdId}`,
      { cookie: ownerBCookie },
    )
    expect(bOwnAId.status).toBe(404)

    // Duplicate overlapping -> 409
    const dupRes = await send(`/v1/clinics/${CLINIC_A}/appointments`, {
      method: "POST",
      cookie: secACookie,
      body: {
        patientId: PATIENT_A,
        providerId: PROV_A_DOC,
        branchId: BRANCH_A,
        serviceId: SERVICE_A,
        startsAt: "2026-01-07T07:00:00.000Z",
        source: "phone",
      },
    })
    expect(dupRes.status).toBe(409)

    // Secretary PATCH arrived, then unchanged PATCH
    const arrivedRes = await send(
      `/v1/clinics/${CLINIC_A}/appointments/${createdId}`,
      {
        method: "PATCH",
        cookie: secACookie,
        body: { action: "transition", status: "arrived" },
      },
    )
    expect(arrivedRes.status).toBe(200)

    const noopRes = await send(
      `/v1/clinics/${CLINIC_A}/appointments/${createdId}`,
      {
        method: "PATCH",
        cookie: secACookie,
        body: { action: "transition", status: "arrived" },
      },
    )
    expect(noopRes.status).toBe(200)

    const evCount = await testDb.admin.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM public.appointment_events WHERE clinic_id = $1 AND appointment_id = $2",
      [CLINIC_A, createdId],
    )
    expect(evCount.rows[0]?.count).toBe("2")

    const auditCount = await testDb.admin.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM public.audit_log WHERE clinic_id = $1 AND entity_id = $2",
      [CLINIC_A, createdId],
    )
    expect(auditCount.rows[0]?.count).toBe("2")

    // Nurse gets list 200 and PATCH 403
    const nurseList = await send(
      `/v1/clinics/${CLINIC_A}/appointments?date=2026-01-07`,
      { cookie: nurseACookie },
    )
    expect(nurseList.status).toBe(200)
    const nursePatch = await send(
      `/v1/clinics/${CLINIC_A}/appointments/${createdId}`,
      {
        method: "PATCH",
        cookie: nurseACookie,
        body: { action: "transition", status: "in_room" },
      },
    )
    expect(nursePatch.status).toBe(403)

    // Reschedule arrived -> 409
    const reschedArrived = await send(
      `/v1/clinics/${CLINIC_A}/appointments/${createdId}`,
      {
        method: "PATCH",
        cookie: ownerACookie,
        body: {
          action: "reschedule",
          startsAt: "2026-01-07T07:30:00.000Z",
        },
      },
    )
    expect(reschedArrived.status).toBe(409)

    // Doctor forbidden on cancel, arrived, reschedule, notes; allowed on own in_room
    for (const forbiddenBody of [
      { action: "transition", status: "cancelled" },
      { action: "transition", status: "arrived" },
      { action: "reschedule", startsAt: "2026-01-07T07:30:00.000Z" },
      { action: "notes", notes: "test" },
    ]) {
      const res = await send(
        `/v1/clinics/${CLINIC_A}/appointments/${createdId}`,
        { method: "PATCH", cookie: docACookie, body: forbiddenBody },
      )
      expect(res.status).toBe(403)
    }

    const docInRoom = await send(
      `/v1/clinics/${CLINIC_A}/appointments/${createdId}`,
      {
        method: "PATCH",
        cookie: docACookie,
        body: { action: "transition", status: "in_room" },
      },
    )
    expect(docInRoom.status).toBe(200)

    // Doctor busy at BRANCH_A (07:00-07:30) cannot be booked at BRANCH_A2 at 07:00 or 07:15
    const crossBranchSlots = await send(
      `/v1/clinics/${CLINIC_A}/appointment-slots?date=2026-01-07&branchId=${BRANCH_A2}&providerId=${PROV_A_DOC}&serviceId=${SERVICE_A}`,
      { cookie: secACookie },
    )
    expect(crossBranchSlots.status).toBe(200)
    const crossBody = (await crossBranchSlots.json()) as {
      data: Array<{ startsAt: string }>
    }
    expect(crossBody.data.map((s) => s.startsAt)).toEqual([
      "2026-01-07T07:30:00.000Z",
    ])

    const crossBranchConflict = await send(
      `/v1/clinics/${CLINIC_A}/appointments`,
      {
        method: "POST",
        cookie: secACookie,
        body: {
          patientId: PATIENT_A,
          providerId: PROV_A_DOC,
          branchId: BRANCH_A2,
          serviceId: SERVICE_A,
          startsAt: "2026-01-07T07:15:00.000Z",
          source: "phone",
        },
      },
    )
    expect(crossBranchConflict.status).toBe(409)
  })

  it("records who ended a visit and tells only this clinic's appointment readers", async () => {
    const base = `/v1/clinics/${CLINIC_A}/appointments`
    const move = (id: string, cookie: string, status: string) =>
      send(`${base}/${id}`, {
        method: "PATCH",
        cookie,
        body: { action: "transition", status },
      })
    const ended = async (id: string, cookie: string) => {
      const res = await send(`${base}/${id}/ended`, { cookie })
      expect(res.status).toBe(200)
      return ((await res.json()) as { data: unknown }).data
    }

    expect(await ended(createdId, secACookie)).toBeNull()
    expect((await move(createdId, secACookie, "done")).status).toBe(200)
    expect(await ended(createdId, docACookie)).toEqual({
      name: "سكرتيرة أ",
      role: "secretary",
      at: nowIso,
    })

    // The same visit, put back in the room, ended this time by its doctor.
    await testDb.admin.query(
      "UPDATE public.appointments SET status = 'in_room' WHERE id = $1",
      [createdId],
    )
    await testDb.admin.query(
      "UPDATE public.queue_entries SET left_at = NULL WHERE appointment_id = $1",
      [createdId],
    )
    await testDb.admin.query(
      "DELETE FROM public.audit_log WHERE entity_id = $1 AND diff_json ->> 'toStatus' = 'done'",
      [createdId],
    )
    expect((await move(createdId, docACookie, "done")).status).toBe(200)
    expect(await ended(createdId, secACookie)).toMatchObject({
      name: "طبيب أ",
      role: "doctor",
    })

    const path = `${base}/${createdId}/ended`
    expect((await send(path)).status).toBe(401)
    expect((await send(path, { cookie: accACookie })).status).toBe(403)
    expect((await send(path, { cookie: ownerBCookie })).status).toBe(403)
    const other = await send(
      `/v1/clinics/${CLINIC_B}/appointments/${createdId}/ended`,
      { cookie: ownerBCookie },
    )
    expect(other.status).toBe(404)
  })

  it("returns one patient's coming visits and missed ids, within the clinic only", async () => {
    // Copies of the visit above on other days and in other states.
    const copy = async (n: number, days: number, status: string) => {
      const copyId = `018f0f0f-0000-7000-8000-00000000770${n}`
      await testDb.admin.query(
        `INSERT INTO public.appointments
           (id, clinic_id, patient_id, provider_id, branch_id, service_id,
            starts_at, ends_at, status, source, booking_code, created_at, updated_at)
         SELECT $2, clinic_id, patient_id, provider_id, branch_id, service_id,
            $3::timestamptz + make_interval(days => $4),
            $3::timestamptz + make_interval(days => $4, mins => 30),
            $5, source, $6, created_at, updated_at
         FROM public.appointments WHERE id = $1`,
        [createdId, copyId, nowIso, days, status, `PATIENTVIS0${n}`],
      )
      return copyId
    }
    const tomorrow = await copy(1, 1, "booked")
    const last = await copy(2, 30, "confirmed")
    await copy(3, 31, "booked")
    const cancelled = await copy(4, -40, "cancelled")
    const missed = await copy(5, 2, "no_show")

    const path = `/v1/clinics/${CLINIC_A}/patients/${PATIENT_A}/appointments`
    const res = await send(path, { cookie: secACookie })
    expect(res.status).toBe(200)
    expect(res.headers.get("cache-control")).toBe("no-store")
    const body = patientVisitsSchema.parse(await res.json()).data
    expect(body.coming.map((row) => row.id)).toEqual([tomorrow, missed, last])
    expect([...body.closedIds].sort()).toEqual([cancelled, missed].sort())

    expect((await send(path)).status).toBe(401)
    expect((await send(path, { cookie: accACookie })).status).toBe(403)
    expect((await send(path, { cookie: ownerBCookie })).status).toBe(403)
    const other = await send(
      `/v1/clinics/${CLINIC_B}/patients/${PATIENT_A}/appointments`,
      { cookie: ownerBCookie },
    )
    expect(await other.json()).toEqual({ data: { coming: [], closedIds: [] } })
  })
})
