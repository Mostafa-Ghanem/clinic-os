import { auditLog } from "@clinic-os/db/schema/audit"
import { bookingPhoneMatches } from "@clinic-os/db/schema/booking-phone-matches"
import { branches, clinics } from "@clinic-os/db/schema/locations"
import { patients } from "@clinic-os/db/schema/patients"
import { appointments, schedules } from "@clinic-os/db/schema/scheduling"
import { services } from "@clinic-os/db/schema/services"
import { memberships, providers, users } from "@clinic-os/db/schema/staff"
import { createTestDatabase, type TestDatabase } from "@clinic-os/db/test"
import { and, eq } from "drizzle-orm"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { createApp } from "../../app.ts"
import { createIdentity, signIn } from "../auth/instance.ts"
import { createBookingService } from "./booking-service.ts"
import { issueChallenge } from "./challenge-service.ts"
import { withPublished } from "./scope.ts"

const id = (n: number) =>
  `018f3f0f-0000-7000-8000-${String(n).padStart(12, "0")}`
const CLINIC_ID = id(1)
const BRANCH_ID = id(4)
const PROVIDER_ID = id(5)
const SERVICE_ID = id(6)
const EXISTING_PATIENT_ID = id(8)
const PHONE = "+201012345678"
const NOW = "2026-02-01T00:00:00.000Z"
const SLOT = "2026-02-03T08:00:00.000Z"
const OTP_SECRET = Buffer.alloc(32, 9)
const ORIGIN = "https://clinic.example.test"
const AUTH_CONFIG = {
  trustedOrigin: ORIGIN,
  secret: "synthetic-phone-match-auth-secret-32c",
}
const PASSWORD = "SyntheticPassword123!"

let db: TestDatabase
let seq = 100
let secCookie = ""
let docCookie = ""

describe("online booking phone-match review flow", () => {
  beforeAll(async () => {
    db = await createTestDatabase()
    const secUser = await db.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      return createIdentity(tx, AUTH_CONFIG, {
        name: "Receptionist",
        email: "reception@example.test",
        password: PASSWORD,
      })
    })
    const docUser = await db.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      return createIdentity(tx, AUTH_CONFIG, {
        name: "Doctor",
        email: "doctor@example.test",
        password: PASSWORD,
      })
    })
    const secSignIn = await db.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      return signIn(
        tx,
        AUTH_CONFIG,
        { email: "reception@example.test", password: PASSWORD },
        new Headers(),
      )
    })
    secCookie = secSignIn.cookies[0]?.split(";", 1)[0] ?? ""
    const docSignIn = await db.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      return signIn(
        tx,
        AUTH_CONFIG,
        { email: "doctor@example.test", password: PASSWORD },
        new Headers(),
      )
    })
    docCookie = docSignIn.cookies[0]?.split(";", 1)[0] ?? ""

    await db.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_ID)
      await tx.orm.insert(clinics).values({
        id: CLINIC_ID,
        name: "عيادة تطابق",
        slug: "phone-match-test",
        published: true,
      })
      await tx.orm.insert(memberships).values([
        {
          id: id(2),
          clinicId: CLINIC_ID,
          userId: secUser.id,
          role: "secretary",
        },
        {
          id: id(3),
          clinicId: CLINIC_ID,
          userId: docUser.id,
          role: "doctor",
        },
      ])
      await tx.orm
        .insert(branches)
        .values({ id: BRANCH_ID, clinicId: CLINIC_ID, name: "الفرع" })
      await tx.orm.insert(providers).values({
        id: PROVIDER_ID,
        clinicId: CLINIC_ID,
        userId: docUser.id,
        displayName: "طبيب",
      })
      await tx.orm.insert(services).values({
        id: SERVICE_ID,
        clinicId: CLINIC_ID,
        nameAr: "كشف",
        kind: "consultation",
        durationMin: 30,
        pricePiastres: 10000,
        onlineVisible: true,
      })
      await tx.orm.insert(schedules).values({
        id: id(7),
        clinicId: CLINIC_ID,
        providerId: PROVIDER_ID,
        branchId: BRANCH_ID,
        weekday: 2,
        startTime: "10:00",
        endTime: "12:00",
        slotMin: 30,
      })
      await tx.orm.insert(patients).values({
        id: EXISTING_PATIENT_ID,
        clinicId: CLINIC_ID,
        fullName: "مريض قديم",
        fullNameNormalized: "مريض قديم",
        sex: "unknown",
        phoneE164: PHONE,
      })
    })
  })

  afterAll(async () => db?.close())

  it("flags duplicate phone without auto-linking or revealing match to public, then lets reception link with audit", async () => {
    const book = createBookingService({
      clock: () => new Date(NOW),
      newId: () => id(seq++),
      bookingCode: () => "MCH123MCH123",
    })
    const issued = await withPublished(
      db.database,
      "phone-match-test",
      (scope) =>
        issueChallenge(scope, PHONE, NOW, {
          secret: OTP_SECRET,
          newId: () => id(seq++),
          newCode: () => "123456",
        }),
    )
    const receipt = await book(
      db.database,
      "phone-match-test",
      {
        fullName: "قريب بنفس الهاتف",
        phoneE164: PHONE,
        challengeHandle: issued?.challengeHandle ?? "",
        code: "123456",
        branchId: BRANCH_ID,
        providerId: PROVIDER_ID,
        serviceId: SERVICE_ID,
        startsAt: SLOT,
        reminderOptIn: false,
      },
      OTP_SECRET,
    )
    // Public receipt reveals nothing about existing patient rows.
    expect(Object.keys(receipt).sort()).toEqual([
      "bookingCode",
      "depositStatus",
      "endsAt",
      "manageToken",
      "startsAt",
      "status",
    ])

    const app = createApp({
      logger: () => undefined,
      auth: { database: db.database, config: AUTH_CONFIG },
    })

    // Doctor lacks appointments:write / patients:write so cannot resolve.
    const listRes = await app.request(
      `/v1/clinics/${CLINIC_ID}/booking-phone-matches`,
      { headers: { cookie: secCookie } },
    )
    expect(listRes.status).toBe(200)
    const listed = (await listRes.json()) as {
      data: Array<{
        id: string
        appointmentId: string
        newPatientId: string
        matchedPatientId: string
        status: string
      }>
    }
    expect(listed.data).toHaveLength(1)
    const match = listed.data[0]
    expect(match?.matchedPatientId).toBe(EXISTING_PATIENT_ID)
    expect(match?.newPatientId).not.toBe(EXISTING_PATIENT_ID)
    expect(match?.status).toBe("pending")

    // Appointment is still attached to the new patient row (no auto-link).
    const beforeAppt = await db.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_ID)
      const [row] = await tx.orm
        .select()
        .from(appointments)
        .where(eq(appointments.id, match?.appointmentId ?? ""))
      return row
    })
    expect(beforeAppt?.patientId).toBe(match?.newPatientId)

    // Doctor is forbidden from resolving.
    const docResolve = await app.request(
      `/v1/clinics/${CLINIC_ID}/booking-phone-matches/${match?.id}/resolve`,
      {
        method: "POST",
        headers: {
          cookie: docCookie,
          origin: ORIGIN,
          "content-type": "application/json",
        },
        body: JSON.stringify({ action: "link" }),
      },
    )
    expect(docResolve.status).toBe(403)

    // Reception links the appointment to the existing patient file.
    const secResolve = await app.request(
      `/v1/clinics/${CLINIC_ID}/booking-phone-matches/${match?.id}/resolve`,
      {
        method: "POST",
        headers: {
          cookie: secCookie,
          origin: ORIGIN,
          "content-type": "application/json",
        },
        body: JSON.stringify({ action: "link" }),
      },
    )
    expect(secResolve.status).toBe(200)
    expect(await secResolve.json()).toMatchObject({
      data: { status: "linked", patientId: EXISTING_PATIENT_ID },
    })

    // Re-resolving fails with 409 CONFLICT.
    const replay = await app.request(
      `/v1/clinics/${CLINIC_ID}/booking-phone-matches/${match?.id}/resolve`,
      {
        method: "POST",
        headers: {
          cookie: secCookie,
          origin: ORIGIN,
          "content-type": "application/json",
        },
        body: JSON.stringify({ action: "dismiss" }),
      },
    )
    expect(replay.status).toBe(409)

    // Audit row recorded and appointment updated.
    const verified = await db.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_ID)
      const [appt] = await tx.orm
        .select()
        .from(appointments)
        .where(eq(appointments.id, match?.appointmentId ?? ""))
      const [flagged] = await tx.orm
        .select()
        .from(bookingPhoneMatches)
        .where(eq(bookingPhoneMatches.id, match?.id ?? ""))
      const audits = await tx.orm
        .select()
        .from(auditLog)
        .where(
          and(
            eq(auditLog.clinicId, CLINIC_ID),
            eq(auditLog.entityId, match?.appointmentId ?? ""),
          ),
        )
      return { appt, flagged, audits }
    })
    expect(verified.appt?.patientId).toBe(EXISTING_PATIENT_ID)
    expect(verified.flagged?.status).toBe("linked")
    expect(
      verified.audits.some((a) => {
        const diff = a.diffJson as Record<string, unknown>
        return diff.source === "reception_phone_match_link"
      }),
    ).toBe(true)
  })
})
