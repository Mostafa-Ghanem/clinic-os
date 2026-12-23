import { payments } from "@clinic-os/db/schema/billing"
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
import { createFakeDepositPort, FAKE_DEPOSIT_PROVIDER } from "./deposits.ts"
import { withPublished } from "./scope.ts"
import { createFakeSettlementService } from "./settlement.ts"

const id = (n: number) =>
  `018f2b0b-0000-7000-8000-${String(n).padStart(12, "0")}`
const now = "2026-02-01T00:00:00.000Z"
const secret = Buffer.alloc(32, 13)
let db: TestDatabase
let seq = 100
let codeSeq = 1
let refSeq = 1
let recSeq = 1
const nextId = () => id(seq++)
const nextCode = () => `SET${String(codeSeq++).padStart(9, "0")}`
const nextRef = () => `fake_dep_set_${String(refSeq++).padStart(4, "0")}`
const nextReceipt = () => `R-SET${String(recSeq++).padStart(9, "0")}`

beforeAll(async () => {
  db = await createTestDatabase()
  await db.database.transaction(async (tx) => {
    await tx.setRole("clinic_auth")
    await tx.orm.insert(users).values([
      { id: id(2), name: "Owner A", email: "set-owner-a@example.test" },
      { id: id(12), name: "Owner B", email: "set-owner-b@example.test" },
    ])
  })
  for (const [clinicId, ownerId, slug, mode] of [
    [id(1), id(2), "set-instant", "instant"],
    [id(11), id(12), "set-approval", "approval"],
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
        bookingMode: mode,
        depositPiastres: 12500,
      })
      await tx.orm.insert(memberships).values({
        id: id(base + 3),
        clinicId,
        userId: ownerId,
        role: "owner",
      })
      await tx.orm
        .insert(branches)
        .values({ id: id(base + 4), clinicId, name: "فرع تسوية" })
      await tx.orm.insert(providers).values({
        id: id(base + 5),
        clinicId,
        userId: ownerId,
        displayName: "طبيب تسوية",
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
        endTime: "13:00",
        slotMin: 30,
      })
    })
  }
})

afterAll(async () => db?.close())

async function bookWithDeposit(
  slug: string,
  base: number,
  phone: string,
  startsAt: string,
) {
  const port = createFakeDepositPort({
    capability: { enabled: true, provider: FAKE_DEPOSIT_PROVIDER },
    newId: nextId,
    newReference: nextRef,
  })
  const book = createBookingService({
    clock: () => new Date(now),
    newId: nextId,
    bookingCode: nextCode,
    ports: { reserveDeposit: port.reserveDeposit },
  })
  const issued = await withPublished(db.database, slug, (scope) =>
    issueChallenge(scope, phone, now, {
      secret,
      newId: nextId,
      newCode: () => "123456",
    }),
  )
  await book(
    db.database,
    slug,
    {
      fullName: "مريض تسوية",
      phoneE164: phone,
      challengeHandle: issued?.challengeHandle ?? "",
      code: "123456",
      branchId: id(base + 4),
      providerId: id(base + 5),
      serviceId: id(base + 6),
      startsAt,
      reminderOptIn: false,
    },
    secret,
  )
  const rows = await withPublished(db.database, slug, (scope) =>
    scope.orm.select().from(bookingDeposits),
  )
  const latest = rows[rows.length - 1]
  if (!latest?.providerReference) throw new Error("Missing deposit fixture")
  return latest
}

it("settles instant booking once, rejects wrong merchant/amount, deduplicates replay", async () => {
  const dep = await bookWithDeposit(
    "set-instant",
    0,
    "+201012345701",
    "2026-02-03T08:00:00.000Z",
  )
  const settle = createFakeSettlementService({
    clock: () => new Date("2026-02-01T00:05:00.000Z"),
    newId: nextId,
    receiptNumber: nextReceipt,
  })
  // Wrong merchant
  await expect(
    settle(db.database, {
      verified: true,
      merchantClinicId: id(11),
      provider: "fake",
      providerReference: dep.providerReference ?? "",
      amountPiastres: 12500,
      currency: "EGP",
      outcome: "paid",
    }),
  ).rejects.toMatchObject({ code: "NOT_FOUND" })
  // Changed amount
  await expect(
    settle(db.database, {
      verified: true,
      merchantClinicId: id(1),
      provider: "fake",
      providerReference: dep.providerReference ?? "",
      amountPiastres: 12000,
      currency: "EGP",
      outcome: "paid",
    }),
  ).rejects.toMatchObject({ code: "VALIDATION_ERROR" })

  const settled = await settle(db.database, {
    verified: true,
    merchantClinicId: id(1),
    provider: "fake",
    providerReference: dep.providerReference ?? "",
    amountPiastres: 12500,
    currency: "EGP",
    outcome: "paid",
  })
  expect(settled).toMatchObject({
    outcome: "settled",
    depositStatus: "paid",
    appointmentStatus: "confirmed",
  })

  // Duplicate reference returns duplicate without extra payment
  const dup = await settle(db.database, {
    verified: true,
    merchantClinicId: id(1),
    provider: "fake",
    providerReference: dep.providerReference ?? "",
    amountPiastres: 12500,
    currency: "EGP",
    outcome: "paid",
  })
  expect(dup).toMatchObject({
    outcome: "duplicate",
    paymentId: settled.paymentId,
  })
  const payRows = await withPublished(db.database, "set-instant", (scope) =>
    scope.orm.select().from(payments),
  )
  expect(payRows).toHaveLength(1)
  expect(payRows[0]).toMatchObject({
    method: "card",
    chargeId: null,
    cashboxSessionId: null,
    receivedBy: null,
    amountPiastres: 12500,
  })
})

it("keeps approval booking as booked and rolls back on injected failure", async () => {
  const dep = await bookWithDeposit(
    "set-approval",
    10,
    "+201012345702",
    "2026-02-03T08:00:00.000Z",
  )
  const failingSettle = createFakeSettlementService({
    clock: () => new Date("2026-02-01T00:05:00.000Z"),
    newId: nextId,
    receiptNumber: nextReceipt,
    reconcile: async () => {
      throw new Error("boom")
    },
  })
  await expect(
    failingSettle(db.database, {
      verified: true,
      merchantClinicId: id(11),
      provider: "fake",
      providerReference: dep.providerReference ?? "",
      amountPiastres: 12500,
      currency: "EGP",
      outcome: "paid",
    }),
  ).rejects.toThrow("boom")

  const payAfterFail = await withPublished(
    db.database,
    "set-approval",
    (scope) => scope.orm.select().from(payments),
  )
  expect(payAfterFail).toHaveLength(0)

  const settle = createFakeSettlementService({
    clock: () => new Date("2026-02-01T00:05:00.000Z"),
    newId: nextId,
    receiptNumber: nextReceipt,
  })
  const ok = await settle(db.database, {
    verified: true,
    merchantClinicId: id(11),
    provider: "fake",
    providerReference: dep.providerReference ?? "",
    amountPiastres: 12500,
    currency: "EGP",
    outcome: "paid",
  })
  expect(ok).toMatchObject({
    outcome: "settled",
    depositStatus: "paid",
    appointmentStatus: "booked",
  })
})

it("failed event leaves no credit, cancels held slot, and a late payment is still recorded", async () => {
  const dep = await bookWithDeposit(
    "set-instant",
    0,
    "+201012345703",
    "2026-02-03T08:30:00.000Z",
  )
  const settle = createFakeSettlementService({
    clock: () => new Date("2026-02-01T00:06:00.000Z"),
    newId: nextId,
    receiptNumber: nextReceipt,
  })
  const failed = await settle(db.database, {
    verified: true,
    merchantClinicId: id(1),
    provider: "fake",
    providerReference: dep.providerReference ?? "",
    amountPiastres: 12500,
    currency: "EGP",
    outcome: "failed",
  })
  expect(failed).toMatchObject({
    outcome: "failed",
    depositStatus: "failed",
    appointmentStatus: "cancelled",
    paymentId: null,
  })
  const [appt] = await withPublished(db.database, "set-instant", (scope) =>
    scope.orm
      .select()
      .from(appointments)
      .where(eq(appointments.id, dep.appointmentId)),
  )
  expect(appt?.status).toBe("cancelled")
  // Money captured after the failure is recorded and flagged, never dropped.
  await expect(
    settle(db.database, {
      verified: true,
      merchantClinicId: id(1),
      provider: "fake",
      providerReference: dep.providerReference ?? "",
      amountPiastres: 12500,
      currency: "EGP",
      outcome: "paid",
    }),
  ).resolves.toMatchObject({
    outcome: "settled",
    depositStatus: "paid",
    appointmentStatus: "cancelled",
    needsReview: true,
  })
})
