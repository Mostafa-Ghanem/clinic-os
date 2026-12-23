import { branches, clinics } from "@clinic-os/db/schema/locations"
import { patients } from "@clinic-os/db/schema/patients"
import { schedules } from "@clinic-os/db/schema/scheduling"
import { services } from "@clinic-os/db/schema/services"
import { memberships, providers, users } from "@clinic-os/db/schema/staff"
import { createTestDatabase, type TestDatabase } from "@clinic-os/db/test"
import { afterAll, beforeAll, expect, it } from "vitest"
import { createBookingService } from "./booking-service.ts"
import { issueChallenge, verifyAndConsume } from "./challenge-service.ts"
import { withPublished } from "./scope.ts"

const id = (n: number) =>
  `018f0f0f-0000-7000-8000-${String(n).padStart(12, "0")}`
const now = "2026-02-01T00:00:00.000Z"
const start = "2026-02-03T08:00:00.000Z"
const phone = "+201012345678"
const secret = Buffer.alloc(32, 9)
let db: TestDatabase
let sequence = 100
const book = createBookingService({
  clock: () => new Date(now),
  newId: () => id(sequence++),
  bookingCode: () => "ABC123ABC123",
})

beforeAll(async () => {
  db = await createTestDatabase()
  await db.database.transaction(async (tx) => {
    await tx.setRole("clinic_auth")
    await tx.orm.insert(users).values({
      id: id(2),
      name: "Synthetic Owner",
      email: "online-owner@example.test",
    })
  })
  await db.database.transaction(async (tx) => {
    await tx.setRole("clinic_app")
    await tx.setLocal("app.clinic_id", id(1))
    await tx.orm.insert(clinics).values({
      id: id(1),
      name: "عيادة اختبار",
      slug: "online-test",
      published: true,
    })
    await tx.orm
      .insert(memberships)
      .values({ id: id(3), clinicId: id(1), userId: id(2), role: "owner" })
    await tx.orm
      .insert(branches)
      .values({ id: id(4), clinicId: id(1), name: "فرع اختبار" })
    await tx.orm.insert(providers).values({
      id: id(5),
      clinicId: id(1),
      userId: id(2),
      displayName: "طبيب اختبار",
    })
    await tx.orm.insert(services).values({
      id: id(6),
      clinicId: id(1),
      nameAr: "خدمة اختبار",
      kind: "consultation",
      durationMin: 30,
      pricePiastres: 10000,
      onlineVisible: true,
    })
    await tx.orm.insert(schedules).values({
      id: id(7),
      clinicId: id(1),
      providerId: id(5),
      branchId: id(4),
      weekday: 2,
      startTime: "10:00",
      endTime: "11:00",
      slotMin: 30,
    })
    await tx.orm.insert(patients).values([
      {
        id: id(8),
        clinicId: id(1),
        fullName: "مريض تجريبي أ",
        fullNameNormalized: "مريض تجريبي أ",
        sex: "unknown",
        phoneE164: phone,
      },
      {
        id: id(9),
        clinicId: id(1),
        fullName: "مريض تجريبي ب",
        fullNameNormalized: "مريض تجريبي ب",
        sex: "unknown",
        phoneE164: phone,
      },
    ])
  })
})
afterAll(async () => db?.close())

it("creates a distinct patient and appointment, then rejects replay", async () => {
  const issued = await withPublished(db.database, "online-test", (scope) =>
    issueChallenge(scope, phone, now, {
      secret,
      newId: () => id(10),
      newCode: () => "123456",
    }),
  )
  const input = {
    fullName: "مريض تجريبي ج",
    phoneE164: phone,
    challengeHandle: issued?.challengeHandle ?? "",
    code: "123456",
    branchId: id(4),
    providerId: id(5),
    serviceId: id(6),
    startsAt: start,
    reminderOptIn: false,
  }
  const receipt = await book(db.database, "online-test", input, secret)
  expect(receipt).toMatchObject({
    status: "confirmed",
    depositStatus: "none",
    startsAt: start,
  })
  expect(receipt.manageToken).toMatch(/^[A-Za-z0-9_-]{43}$/)
  const rows = await withPublished(db.database, "online-test", (scope) =>
    scope.orm.select().from(patients),
  )
  expect(rows).toHaveLength(3)
  expect(
    rows.filter((row) => row.phoneE164 === phone).map((row) => row.fullName),
  ).toContain("مريض تجريبي ج")
  // A used code and an unknown handle get the same answer, so the page can say
  // that the code is the problem without telling which part failed.
  for (const attempt of [input, { ...input, challengeHandle: "x".repeat(43) }])
    await expect(
      book(db.database, "online-test", attempt, secret),
    ).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      details: [{ path: "body.code", code: "invalid_code" }],
    })
})

it("rolls back OTP consumption when a slot is occupied", async () => {
  const secondPhone = "+201112345678"
  const issued = await withPublished(db.database, "online-test", (scope) =>
    issueChallenge(scope, secondPhone, now, {
      secret,
      newId: () => id(11),
      newCode: () => "654321",
    }),
  )
  const input = {
    fullName: "مريض تجريبي د",
    phoneE164: secondPhone,
    challengeHandle: issued?.challengeHandle ?? "",
    code: "654321",
    branchId: id(4),
    providerId: id(5),
    serviceId: id(6),
    startsAt: start,
    reminderOptIn: false,
  }
  await expect(
    book(db.database, "online-test", input, secret),
  ).rejects.toMatchObject({ code: "CONFLICT" })
  expect(
    await withPublished(db.database, "online-test", (scope) =>
      verifyAndConsume(scope, input, now, secret),
    ),
  ).toEqual({ ok: true })
})
