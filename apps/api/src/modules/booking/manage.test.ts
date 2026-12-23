import { branches, clinics } from "@clinic-os/db/schema/locations"
import { reminderPreferences } from "@clinic-os/db/schema/reminder-preferences"
import { schedules } from "@clinic-os/db/schema/scheduling"
import { services } from "@clinic-os/db/schema/services"
import { memberships, providers, users } from "@clinic-os/db/schema/staff"
import { createTestDatabase, type TestDatabase } from "@clinic-os/db/test"
import { and, eq } from "drizzle-orm"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { createBookingService } from "./booking-service.ts"
import { issueChallenge } from "./challenge-service.ts"
import { createManageService } from "./manage.ts"
import { withPublished } from "./scope.ts"

const id = (n: number) =>
  `018f1f0f-0000-7000-8000-${String(n).padStart(12, "0")}`
const now = "2026-02-01T00:00:00.000Z"
const slot1 = "2026-02-03T08:00:00.000Z"
const slot2 = "2026-02-03T08:30:00.000Z"
const slot3 = "2026-02-03T09:00:00.000Z"
const phone = "+201012345678"
const secret = Buffer.alloc(32, 7)

let db: TestDatabase
let sequence = 200
let codeSeq = 1
const nextId = () => id(sequence++)
const nextCode = () => `MAN${String(codeSeq++).padStart(9, "0")}`

async function createOnlineBooking(
  slug: string,
  phoneE164: string,
  startsAt: string,
  reminderOptIn = true,
  depositReserve?: () => Promise<void>,
) {
  const book = createBookingService({
    clock: () => new Date(now),
    newId: nextId,
    bookingCode: nextCode,
    ports: depositReserve
      ? { reserveDeposit: async () => depositReserve() }
      : {},
  })
  const issued = await withPublished(db.database, slug, (scope) =>
    issueChallenge(scope, phoneE164, now, {
      secret,
      newId: nextId,
      newCode: () => "123456",
    }),
  )
  return book(
    db.database,
    slug,
    {
      fullName: "مريض إدارة تجريبي",
      phoneE164,
      challengeHandle: issued?.challengeHandle ?? "",
      code: "123456",
      branchId: id(4),
      providerId: id(5),
      serviceId: id(6),
      startsAt,
      reminderOptIn,
    },
    secret,
  )
}

beforeAll(async () => {
  db = await createTestDatabase()
  await db.database.transaction(async (tx) => {
    await tx.setRole("clinic_auth")
    await tx.orm.insert(users).values({
      id: id(2),
      name: "Synthetic Manage Owner",
      email: "manage-owner@example.test",
    })
  })
  await db.database.transaction(async (tx) => {
    await tx.setRole("clinic_app")
    await tx.setLocal("app.clinic_id", id(1))
    await tx.orm.insert(clinics).values({
      id: id(1),
      name: "عيادة إدارة",
      slug: "manage-test",
      published: true,
    })
    await tx.orm
      .insert(memberships)
      .values({ id: id(3), clinicId: id(1), userId: id(2), role: "owner" })
    await tx.orm
      .insert(branches)
      .values({ id: id(4), clinicId: id(1), name: "فرع إدارة" })
    await tx.orm.insert(providers).values({
      id: id(5),
      clinicId: id(1),
      userId: id(2),
      displayName: "طبيب إدارة",
    })
    await tx.orm.insert(services).values({
      id: id(6),
      clinicId: id(1),
      nameAr: "كشف تجريبي",
      kind: "consultation",
      durationMin: 30,
      pricePiastres: 15000,
      onlineVisible: true,
    })
    await tx.orm.insert(schedules).values({
      id: id(7),
      clinicId: id(1),
      providerId: id(5),
      branchId: id(4),
      weekday: 2,
      startTime: "10:00",
      endTime: "12:00",
      slotMin: 30,
    })
  })
})

afterAll(async () => db?.close())

describe("booking manage service", () => {
  it("acknowledges, rotates token, stops reminders, reschedules, and cancels", async () => {
    const reconciled: string[] = []
    const manage = createManageService({
      clock: () => new Date(now),
      newId: nextId,
      ports: {
        reconcile: async (_scope, appointmentId) => {
          reconciled.push(appointmentId)
        },
      },
    })
    const initial = await createOnlineBooking("manage-test", phone, slot1, true)
    expect(initial.manageToken).toBeTruthy()
    const firstToken = initial.manageToken as string

    // Acknowledge rotates the token and consumes the old one.
    const acked = await manage(db.database, "manage-test", {
      token: firstToken,
      action: "acknowledge",
    })
    expect(acked.manageToken).toBeTruthy()
    expect(acked.manageToken).not.toBe(firstToken)
    await expect(
      manage(db.database, "manage-test", {
        token: firstToken,
        action: "acknowledge",
      }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" })

    // Stop reminders marks optedIn false and sets stoppedAt.
    const stopped = await manage(db.database, "manage-test", {
      token: acked.manageToken as string,
      action: "stop",
    })
    expect(stopped.manageToken).toBeTruthy()
    const [pref] = await withPublished(db.database, "manage-test", (scope) =>
      scope.orm
        .select()
        .from(reminderPreferences)
        .where(
          and(
            eq(reminderPreferences.clinicId, scope.clinicId),
            eq(reminderPreferences.phoneE164, phone),
          ),
        ),
    )
    expect(pref?.optedIn).toBe(false)
    expect(pref?.stoppedAt).toBeTruthy()

    // Reschedule moves the appointment to a new free slot and rotates the token.
    const rescheduled = await manage(db.database, "manage-test", {
      token: stopped.manageToken as string,
      action: "reschedule",
      startsAt: slot2,
    })
    expect(rescheduled.startsAt).toBe(slot2)
    expect(rescheduled.manageToken).toBeTruthy()

    // Cancel ends the manage flow and returns null manageToken.
    const cancelled = await manage(db.database, "manage-test", {
      token: rescheduled.manageToken as string,
      action: "cancel",
    })
    expect(cancelled.status).toBe("cancelled")
    expect(cancelled.manageToken).toBeNull()
    expect(reconciled).toHaveLength(4)
  })

  it("rejects actions after appointment start", async () => {
    const booked = await createOnlineBooking(
      "manage-test",
      "+201112345678",
      slot3,
      false,
    )
    const afterStart = createManageService({
      clock: () => new Date(slot3),
      newId: nextId,
    })
    await expect(
      afterStart(db.database, "manage-test", {
        token: booked.manageToken as string,
        action: "cancel",
      }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" })
  })

  it("blocks cancel/reschedule for paid deposit and cancels pending deposit", async () => {
    await db.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", id(1))
      await tx.orm
        .update(clinics)
        .set({ depositPiastres: 5000 })
        .where(eq(clinics.id, id(1)))
    })
    try {
      const booked = await createOnlineBooking(
        "manage-test",
        "+201212345678",
        slot1,
        false,
        async () => undefined,
      )
      const paidManage = createManageService({
        clock: () => new Date(now),
        newId: nextId,
        ports: {
          depositStatus: async () => "paid",
        },
      })
      await expect(
        paidManage(db.database, "manage-test", {
          token: booked.manageToken as string,
          action: "cancel",
        }),
      ).rejects.toMatchObject({ code: "CONFLICT" })

      const cancelledDeposits: string[] = []
      const pendingManage = createManageService({
        clock: () => new Date(now),
        newId: nextId,
        ports: {
          depositStatus: async () => "pending",
          cancelPendingDeposit: async (_scope, appointmentId) => {
            cancelledDeposits.push(appointmentId)
          },
        },
      })
      const cancelled = await pendingManage(db.database, "manage-test", {
        token: booked.manageToken as string,
        action: "cancel",
      })
      expect(cancelled.status).toBe("cancelled")
      expect(cancelledDeposits).toHaveLength(1)
    } finally {
      await db.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", id(1))
        await tx.orm
          .update(clinics)
          .set({ depositPiastres: 0 })
          .where(eq(clinics.id, id(1)))
      })
    }
  })
})
