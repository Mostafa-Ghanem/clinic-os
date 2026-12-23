import { bookingDeposits } from "@clinic-os/db/schema/booking-deposits"
import { branches, clinics } from "@clinic-os/db/schema/locations"
import { appointments, schedules } from "@clinic-os/db/schema/scheduling"
import { services } from "@clinic-os/db/schema/services"
import { memberships, providers, users } from "@clinic-os/db/schema/staff"
import { createTestDatabase, type TestDatabase } from "@clinic-os/db/test"
import { eq } from "drizzle-orm"
import { afterAll, beforeAll, expect, it } from "vitest"
import { createBookingService } from "./booking-service.ts"
import { issueChallenge } from "./challenge-service.ts"
import {
  assertDepositAllowsChange,
  createFakeDepositPort,
  FAKE_DEPOSIT_PROVIDER,
} from "./deposits.ts"
import { withPublished } from "./scope.ts"

const id = (n: number) =>
  `018f2a0a-0000-7000-8000-${String(n).padStart(12, "0")}`
const now = "2026-02-01T00:00:00.000Z"
const secret = Buffer.alloc(32, 11)
let db: TestDatabase
let seq = 100
let codeSeq = 1
const nextId = () => id(seq++)
const nextCode = () => `DEP${String(codeSeq++).padStart(9, "0")}`

beforeAll(async () => {
  db = await createTestDatabase()
  await db.database.transaction(async (tx) => {
    await tx.setRole("clinic_auth")
    await tx.orm.insert(users).values([
      { id: id(2), name: "Owner A", email: "dep-owner-a@example.test" },
      { id: id(12), name: "Owner B", email: "dep-owner-b@example.test" },
    ])
  })
  for (const [clinicId, ownerId, slug, deposit] of [
    [id(1), id(2), "dep-clinic-a", 12500],
    [id(11), id(12), "dep-clinic-b", 0],
  ] as const) {
    await db.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", clinicId)
      const base = clinicId === id(1) ? 0 : 10
      await tx.orm.insert(clinics).values({
        id: clinicId,
        name: `عيادة ${slug}`,
        slug,
        published: true,
        bookingMode: "instant",
        depositPiastres: deposit,
      })
      await tx.orm.insert(memberships).values({
        id: id(base + 3),
        clinicId,
        userId: ownerId,
        role: "owner",
      })
      await tx.orm
        .insert(branches)
        .values({ id: id(base + 4), clinicId, name: "فرع اختبار" })
      await tx.orm.insert(providers).values({
        id: id(base + 5),
        clinicId,
        userId: ownerId,
        displayName: "طبيب اختبار",
      })
      await tx.orm.insert(services).values({
        id: id(base + 6),
        clinicId,
        nameAr: "كشف",
        kind: "consultation",
        durationMin: 30,
        pricePiastres: 20000,
        onlineVisible: true,
      })
      await tx.orm.insert(schedules).values({
        id: id(base + 7),
        clinicId,
        providerId: id(base + 5),
        branchId: id(base + 4),
        weekday: 2,
        startTime: "10:00",
        endTime: "12:00",
        slotMin: 30,
      })
    })
  }
})

afterAll(async () => db?.close())

async function issueOtp(slug: string, phone: string, code = "123456") {
  return withPublished(db.database, slug, (scope) =>
    issueChallenge(scope, phone, now, {
      secret,
      newId: nextId,
      newCode: () => code,
    }),
  )
}

it("zero deposit bypasses reservation and confirms immediately", async () => {
  const port = createFakeDepositPort({
    capability: { enabled: false, provider: FAKE_DEPOSIT_PROVIDER },
    newId: nextId,
  })
  const book = createBookingService({
    clock: () => new Date(now),
    newId: nextId,
    bookingCode: nextCode,
    ports: { reserveDeposit: port.reserveDeposit },
  })
  const issued = await issueOtp("dep-clinic-b", "+201012345601")
  const receipt = await book(
    db.database,
    "dep-clinic-b",
    {
      fullName: "مريض صفر",
      phoneE164: "+201012345601",
      challengeHandle: issued?.challengeHandle ?? "",
      code: "123456",
      branchId: id(14),
      providerId: id(15),
      serviceId: id(16),
      startsAt: "2026-02-03T08:00:00.000Z",
      reminderOptIn: false,
    },
    secret,
  )
  expect(receipt).toMatchObject({ status: "confirmed", depositStatus: "none" })
  const rows = await withPublished(db.database, "dep-clinic-b", (scope) =>
    scope.orm.select().from(bookingDeposits),
  )
  expect(rows).toHaveLength(0)
})

it("disabled capability fails closed and rolls back appointment", async () => {
  const port = createFakeDepositPort({
    capability: { enabled: false, provider: FAKE_DEPOSIT_PROVIDER },
    newId: nextId,
  })
  const book = createBookingService({
    clock: () => new Date(now),
    newId: nextId,
    bookingCode: nextCode,
    ports: { reserveDeposit: port.reserveDeposit },
  })
  const issued = await issueOtp("dep-clinic-a", "+201012345602")
  await expect(
    book(
      db.database,
      "dep-clinic-a",
      {
        fullName: "مريض مغلق",
        phoneE164: "+201012345602",
        challengeHandle: issued?.challengeHandle ?? "",
        code: "123456",
        branchId: id(4),
        providerId: id(5),
        serviceId: id(6),
        startsAt: "2026-02-03T08:00:00.000Z",
        reminderOptIn: false,
      },
      secret,
    ),
  ).rejects.toMatchObject({ code: "FORBIDDEN" })
  const appts = await withPublished(db.database, "dep-clinic-a", (scope) =>
    scope.orm.select().from(appointments),
  )
  const deps = await withPublished(db.database, "dep-clinic-a", (scope) =>
    scope.orm.select().from(bookingDeposits),
  )
  expect(appts).toHaveLength(0)
  expect(deps).toHaveLength(0)
})

it("reserves 12500 piastres exact, keeps booked status, handles duplicate and wrong clinic", async () => {
  const port = createFakeDepositPort({
    capability: { enabled: true, provider: FAKE_DEPOSIT_PROVIDER },
    newId: nextId,
    newReference: () => "fake_dep_fixed_001",
  })
  const book = createBookingService({
    clock: () => new Date(now),
    newId: nextId,
    bookingCode: nextCode,
    ports: { reserveDeposit: port.reserveDeposit },
  })
  const issued = await issueOtp("dep-clinic-a", "+201012345603")
  const receipt = await book(
    db.database,
    "dep-clinic-a",
    {
      fullName: "مريض عربون",
      phoneE164: "+201012345603",
      challengeHandle: issued?.challengeHandle ?? "",
      code: "123456",
      branchId: id(4),
      providerId: id(5),
      serviceId: id(6),
      startsAt: "2026-02-03T08:00:00.000Z",
      reminderOptIn: false,
    },
    secret,
  )
  expect(receipt).toMatchObject({ status: "booked", depositStatus: "pending" })

  const [dep] = await withPublished(db.database, "dep-clinic-a", (scope) =>
    scope.orm.select().from(bookingDeposits),
  )
  expect(dep).toMatchObject({
    provider: "fake",
    providerReference: "fake_dep_fixed_001",
    amountPiastres: 12500,
    status: "pending",
    paymentId: null,
  })
  const apptId = dep?.appointmentId ?? ""

  // Idempotent retry with same key returns same safe DTO (no secrets/card fields)
  const retry = await withPublished(db.database, "dep-clinic-a", (scope) =>
    port.reserve(scope, apptId, 12500, now, `dep:${apptId}`),
  )
  expect(Object.keys(retry).sort()).toEqual([
    "amountPiastres",
    "appointmentId",
    "id",
    "provider",
    "providerReference",
    "status",
  ])
  // Duplicate with different key violates unique active appointment index
  await expect(
    withPublished(db.database, "dep-clinic-a", (scope) =>
      port.reserve(scope, apptId, 12500, now, `other:${apptId}`),
    ),
  ).rejects.toMatchObject({ code: "CONFLICT" })
  // Wrong amount rejected
  await expect(
    withPublished(db.database, "dep-clinic-a", (scope) =>
      port.reserve(scope, apptId, 9999, now),
    ),
  ).rejects.toMatchObject({ code: "VALIDATION_ERROR" })
  // Wrong clinic sees nothing
  expect(
    await withPublished(db.database, "dep-clinic-b", (scope) =>
      port.depositStatus(scope, apptId),
    ),
  ).toBe("none")

  // Cancel pending deposit
  await withPublished(db.database, "dep-clinic-a", (scope) =>
    port.cancelPendingDeposit(scope, apptId, now),
  )
  const [cancelled] = await withPublished(
    db.database,
    "dep-clinic-a",
    (scope) =>
      scope.orm
        .select()
        .from(bookingDeposits)
        .where(eq(bookingDeposits.id, dep?.id ?? "")),
  )
  expect(cancelled?.status).toBe("cancelled")
  expect(() => assertDepositAllowsChange("paid")).toThrow()
})
