import { afterAll, beforeAll, describe, expect, it } from "vitest"
import {
  createSecurityWorld,
  type SecurityWorld,
  slotAt,
} from "../../../test/security-world.ts"
import { FAKE_DEPOSIT_PROVIDER } from "./deposits.ts"

const DEPOSIT = 5000

describe("deposits survive staff actions and conflicting events", () => {
  let world: SecurityWorld
  let next = 0

  beforeAll(async () => {
    world = await createSecurityWorld({ depositPiastres: DEPOSIT })
  })
  afterAll(async () => world?.close())

  const bookWithDeposit = async () => {
    next += 1
    const booked = await world.book(
      `+20102222${String(next).padStart(4, "0")}`,
      slotAt(next),
      `203.0.113.${next}`,
    )
    expect(booked.status).toBe(201)
    const { rows } = await world.query<{
      id: string
      reference: string
    }>(
      `SELECT a.id, d.provider_reference AS reference
       FROM appointments a JOIN booking_deposits d ON d.appointment_id = a.id
       WHERE a.booking_code = $1`,
      [booked.data.bookingCode],
    )
    const row = rows[0]
    if (row === undefined) throw new Error("Missing deposit fixture")
    return { ...row, manageToken: String(booked.data.manageToken) }
  }

  const moveTo = (appointmentId: string, status: string) =>
    world.call(
      "PATCH",
      `/v1/clinics/${world.clinicA.clinic}/appointments/${appointmentId}`,
      { user: world.users.secretary, body: { action: "transition", status } },
    )

  const settle = (reference: string, outcome: "paid" | "failed" = "paid") => {
    const settlement = world.adapters.settlement
    if (settlement === undefined) throw new Error("Missing settlement fixture")
    return settlement(world.db.database, {
      verified: true,
      merchantClinicId: world.clinicA.clinic,
      provider: FAKE_DEPOSIT_PROVIDER,
      providerReference: reference,
      amountPiastres: DEPOSIT,
      currency: "EGP",
      outcome,
    })
  }

  const stateOf = async (appointmentId: string) => {
    const { rows } = await world.query<Record<string, unknown>>(
      `SELECT a.status AS appointment, d.status AS deposit,
         (SELECT count(*)::int FROM payments p WHERE p.id = d.payment_id) AS payments,
         (SELECT count(*)::int FROM audit_log l
          WHERE l.entity_id = a.id AND l.diff_json->>'needsReview' = 'true') AS reviews
       FROM appointments a JOIN booking_deposits d ON d.appointment_id = a.id
       WHERE a.id = $1`,
      [appointmentId],
    )
    return rows[0]
  }

  it("does not let staff confirm a booking whose deposit is still pending", async () => {
    const booking = await bookWithDeposit()
    expect((await moveTo(booking.id, "confirmed")).status).toBe(409)
    expect(await settle(booking.reference)).toMatchObject({
      outcome: "settled",
      appointmentStatus: "confirmed",
      needsReview: false,
    })
    expect(await stateOf(booking.id)).toEqual({
      appointment: "confirmed",
      deposit: "paid",
      payments: 1,
      reviews: 0,
    })
  })

  it("does not let staff cancel a paid booking without a refund decision", async () => {
    const booking = await bookWithDeposit()
    await settle(booking.reference)
    expect((await moveTo(booking.id, "cancelled")).status).toBe(409)
    expect(await stateOf(booking.id)).toMatchObject({
      appointment: "confirmed",
      deposit: "paid",
    })
  })

  it("keeps a paid booking locked after the clinic turns deposits off", async () => {
    const booking = await bookWithDeposit()
    await settle(booking.reference)
    const manage = (action: string, extra: object = {}) =>
      world.call("POST", "/v1/public/clinics/clinic-a/manage", {
        body: { token: booking.manageToken, action, ...extra },
      })
    await world.query("UPDATE clinics SET deposit_piastres = 0 WHERE id = $1", [
      world.clinicA.clinic,
    ])
    try {
      expect((await manage("cancel")).status).toBe(409)
      expect(
        (await manage("reschedule", { startsAt: slotAt(12) })).status,
      ).toBe(409)
      const acknowledged = await manage("acknowledge")
      expect(acknowledged.data).toMatchObject({
        status: "confirmed",
        depositStatus: "paid",
      })
    } finally {
      await world.query(
        "UPDATE clinics SET deposit_piastres = $2 WHERE id = $1",
        [world.clinicA.clinic, DEPOSIT],
      )
    }
  })

  it("lets a patient cancel a pending deposit after the clinic turns deposits off", async () => {
    const booking = await bookWithDeposit()
    await world.query("UPDATE clinics SET deposit_piastres = 0 WHERE id = $1", [
      world.clinicA.clinic,
    ])
    try {
      const cancelled = await world.call(
        "POST",
        "/v1/public/clinics/clinic-a/manage",
        { body: { token: booking.manageToken, action: "cancel" } },
      )
      expect(cancelled.status).toBe(200)
      expect(await stateOf(booking.id)).toMatchObject({
        appointment: "cancelled",
        deposit: "cancelled",
      })
    } finally {
      await world.query(
        "UPDATE clinics SET deposit_piastres = $2 WHERE id = $1",
        [world.clinicA.clinic, DEPOSIT],
      )
    }
  })

  it("records money captured after staff cancelled, once, and flags it", async () => {
    const booking = await bookWithDeposit()
    expect((await moveTo(booking.id, "cancelled")).status).toBe(200)
    expect(await stateOf(booking.id)).toMatchObject({ deposit: "cancelled" })

    const recorded = await settle(booking.reference)
    expect(recorded).toMatchObject({
      outcome: "settled",
      depositStatus: "paid",
      appointmentStatus: "cancelled",
      needsReview: true,
    })
    expect(await settle(booking.reference)).toMatchObject({
      outcome: "duplicate",
      appointmentStatus: "cancelled",
      paymentId: recorded.paymentId,
    })
    expect(await stateOf(booking.id)).toEqual({
      appointment: "cancelled",
      deposit: "paid",
      payments: 1,
      reviews: 1,
    })
  })

  it("shows the flag to the owner in the audit history", async () => {
    const history = await world.call(
      "GET",
      `/v1/clinics/${world.clinicA.clinic}/audit?page=1&pageSize=50&entity=appointment`,
      { user: world.users.owner },
    )
    expect(history.status).toBe(200)
    expect(JSON.stringify(history.body)).toContain('"needsReview":true')
  })

  it("records money that arrives after a failure event or a status change", async () => {
    const failed = await bookWithDeposit()
    await settle(failed.reference, "failed")
    expect(await settle(failed.reference)).toMatchObject({
      outcome: "settled",
      appointmentStatus: "cancelled",
      needsReview: true,
    })

    // A booking confirmed before the guard existed.
    const confirmed = await bookWithDeposit()
    await world.query(
      "UPDATE appointments SET status = 'confirmed' WHERE id = $1",
      [confirmed.id],
    )
    expect(await settle(confirmed.reference)).toMatchObject({
      outcome: "settled",
      appointmentStatus: "confirmed",
      needsReview: true,
    })
    expect(await stateOf(confirmed.id)).toEqual({
      appointment: "confirmed",
      deposit: "paid",
      payments: 1,
      reviews: 1,
    })
    await expect(settle(confirmed.reference, "failed")).rejects.toMatchObject({
      code: "CONFLICT",
    })
  })
})
