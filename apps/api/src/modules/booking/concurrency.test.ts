import { afterAll, beforeAll, describe, expect, it } from "vitest"
import {
  createSecurityWorld,
  ORIGIN,
  type SecurityWorld,
  slotAt,
  worldId,
} from "../../../test/security-world.ts"
import { FAKE_DEPOSIT_PROVIDER } from "./deposits.ts"
import { enforcePublicLimit, SMS_CLINIC_HOUR_LIMIT } from "./limits.ts"

const DEPOSIT = 5000

// PGlite runs these one after another. On PostgreSQL 16 in CI the requests hold
// separate connections and really compete for the row locks.
describe("requests that race for the same row", () => {
  let world: SecurityWorld
  let next = 0

  beforeAll(async () => {
    world = await createSecurityWorld({ depositPiastres: DEPOSIT })
  })
  afterAll(async () => world?.close())

  const person = () => {
    next += 1
    return {
      phone: `+20104444${String(next).padStart(4, "0")}`,
      ip: `203.0.113.${next}`,
      // Eight people a day, so nobody competes for a slot by accident.
      slot: new Date(
        Date.parse(slotAt(next % 8)) + Math.floor(next / 8) * 86_400_000,
      ).toISOString(),
    }
  }

  const bookOne = async (who = person()) => {
    const booked = await world.book(who.phone, who.slot, who.ip)
    expect(booked.status).toBe(201)
    const { rows } = await world.query<{ id: string; reference: string }>(
      `SELECT a.id, d.provider_reference AS reference
       FROM appointments a JOIN booking_deposits d ON d.appointment_id = a.id
       WHERE a.booking_code = $1`,
      [booked.data.bookingCode],
    )
    const row = rows[0]
    if (row === undefined) throw new Error("Missing booking fixture")
    return { ...row, token: String(booked.data.manageToken) }
  }

  const settle = async (reference: string) => {
    const settlement = world.adapters.settlement
    if (settlement === undefined) throw new Error("Missing settlement fixture")
    return settlement(world.db.database, {
      verified: true,
      merchantClinicId: world.clinicA.clinic,
      provider: FAKE_DEPOSIT_PROVIDER,
      providerReference: reference,
      amountPiastres: DEPOSIT,
      currency: "EGP",
      outcome: "paid",
    })
  }

  const manage = (token: string, action: string) =>
    world.call("POST", "/v1/public/clinics/clinic-a/manage", {
      body: { token, action },
    })

  const stateOf = async (id: string) => {
    const { rows } = await world.query<{
      appointment: string
      deposit: string
      payments: number
      reviews: number
    }>(
      `SELECT a.status AS appointment, d.status AS deposit,
         (SELECT count(*)::int FROM payments p WHERE p.id = d.payment_id) AS payments,
         (SELECT count(*)::int FROM audit_log l
          WHERE l.entity_id = a.id AND l.diff_json->>'needsReview' = 'true') AS reviews
       FROM appointments a JOIN booking_deposits d ON d.appointment_id = a.id
       WHERE a.id = $1`,
      [id],
    )
    return rows[0]
  }

  it("books once with one code", async () => {
    const { phone, ip } = person()
    const challenge = await world.requestCode(phone, ip)
    const code = world.sms.at(-1)?.code ?? ""
    const handle = String(challenge.data.challengeHandle)
    const slots = [slotAt(10), slotAt(11), slotAt(12)]
    const results = await Promise.all(
      slots.map((slot) =>
        world.submitBooking(phone, { handle, code }, slot, ip),
      ),
    )
    const statuses = results.map((result) => result.status)
    expect(statuses.filter((status) => status === 201)).toHaveLength(1)
    expect(statuses.every((status) => status < 500)).toBe(true)
  })

  it("uses a manage token once", async () => {
    const { token } = await bookOne()
    const results = await Promise.all(
      [1, 2, 3].map(() => manage(token, "acknowledge")),
    )
    const statuses = results.map((result) => result.status)
    expect(statuses.filter((status) => status === 200)).toHaveLength(1)
    expect(statuses.every((status) => status < 500)).toBe(true)
  })

  it("records one payment for repeated settlement events", async () => {
    const booking = await bookOne()
    const results = await Promise.all(
      [1, 2, 3, 4].map(() => settle(booking.reference)),
    )
    expect(results.map((result) => result.outcome).sort()).toEqual([
      "duplicate",
      "duplicate",
      "duplicate",
      "settled",
    ])
    expect(await stateOf(booking.id)).toMatchObject({
      deposit: "paid",
      payments: 1,
    })
  })

  it.each(["staff", "patient"])(
    "never loses money when a %s cancellation races the payment",
    async (who) => {
      for (let round = 0; round < 3; round += 1) {
        const booking = await bookOne()
        const cancel =
          who === "patient"
            ? manage(booking.token, "cancel")
            : world.call(
                "PATCH",
                `/v1/clinics/${world.clinicA.clinic}/appointments/${booking.id}`,
                {
                  user: world.users.secretary,
                  body: { action: "transition", status: "cancelled" },
                },
              )
        const [cancelled, settled] = await Promise.all([
          cancel,
          settle(booking.reference),
        ])
        expect(settled.outcome).toBe("settled")
        const won = cancelled.status === 200
        if (!won) expect(cancelled.status).toBe(409)
        expect(await stateOf(booking.id)).toEqual({
          appointment: won ? "cancelled" : "confirmed",
          deposit: "paid",
          payments: 1,
          reviews: won ? 1 : 0,
        })
      }
    },
  )

  it("links a booking to one file only", async () => {
    const who = person()
    const files = [worldId(8001), worldId(8002)]
    for (const id of files) {
      await world.query(
        `INSERT INTO patients (id, clinic_id, full_name, full_name_normalized, sex, phone_e164)
         VALUES ($1, $2, 'مريض قديم', 'مريض قديم', 'unknown', $3)`,
        [id, world.clinicA.clinic, who.phone],
      )
    }
    const booking = await bookOne(who)
    const matches = await world.query<{ id: string; file: string }>(
      "SELECT id, matched_patient_id AS file FROM booking_phone_matches WHERE appointment_id = $1",
      [booking.id],
    )
    expect(matches.rows).toHaveLength(2)
    const results = await Promise.all(
      matches.rows.map((match) =>
        world.call(
          "POST",
          `/v1/clinics/${world.clinicA.clinic}/booking-phone-matches/${match.id}/resolve`,
          { user: world.users.secretary, body: { action: "link" } },
        ),
      ),
    )
    expect(results.map((result) => result.status).sort()).toEqual([200, 409])
    const winner = results.findIndex((result) => result.status === 200)
    const linked = await world.query<{ patient_id: string }>(
      "SELECT patient_id FROM appointments WHERE id = $1",
      [booking.id],
    )
    expect(linked.rows[0]?.patient_id).toBe(matches.rows[winner]?.file)
  })

  it("holds the clinic text ceiling exactly", async () => {
    // Expired rows make every request run the cleanup at the same time too.
    await world.query(
      `INSERT INTO sign_in_limits (scope, subject_digest, window_start, attempts, expires_at)
       SELECT 'client', sha256(convert_to('expired-' || n, 'UTF8')),
         now() - interval '2 days', 1, now() - interval '1 day'
       FROM generate_series(1, 300) AS n`,
    )
    const extra = 10
    const counted = async () =>
      Number(
        (
          await world.query<{ total: number }>(
            "SELECT coalesce(sum(attempts), 0)::int AS total FROM sign_in_limits WHERE expires_at > now()",
          )
        ).rows[0]?.total,
      )
    const before = await counted()
    const results = await Promise.allSettled(
      Array.from({ length: SMS_CLINIC_HOUR_LIMIT + extra }, (_, index) =>
        enforcePublicLimit(world.db.database, {
          operation: "challenge",
          secret: "synthetic-booking-limit-secret-32-chars!",
          client: `synthetic-client-${index}`,
          slug: "ceiling-clinic",
          phoneE164: `+20105555${String(index).padStart(4, "0")}`,
          nowMs: Date.now(),
        }),
      ),
    )
    const refused = results.filter((result) => result.status === "rejected")
    expect(refused).toHaveLength(extra)
    for (const result of refused)
      expect(result.reason).toMatchObject({ code: "RATE_LIMITED" })
    // Each accepted request counts in five phone rows and four ceilings.
    // A refused one leaves no trace in any of them.
    expect((await counted()) - before).toBe(SMS_CLINIC_HOUR_LIMIT * 9)
  })

  it("accepts one code request when several race for one phone", async () => {
    const results = await Promise.allSettled(
      Array.from({ length: 8 }, (_, index) =>
        enforcePublicLimit(world.db.database, {
          operation: "challenge",
          secret: "synthetic-booking-limit-secret-32-chars!",
          client: `racing-client-${index}`,
          slug: "racing-phone-clinic",
          phoneE164: "+201066660001",
          nowMs: Date.now(),
        }),
      ),
    )
    expect(
      results.filter((result) => result.status === "fulfilled"),
    ).toHaveLength(1)
  })

  it("registers one owner with one bootstrap token", async () => {
    const results = await Promise.all(
      [1, 2, 3].map((index) =>
        world.call("POST", "/v1/auth/register-owner", {
          headers: {
            origin: ORIGIN,
            "x-clinic-bootstrap": "bootstrap-token-synthetic-32-characters",
          },
          body: {
            name: "مالك تجريبي",
            email: `racing-owner-${index}@example.test`,
            password: "Synthetic-passphrase-2026",
            clinicName: "عيادة تجريبية",
            clinicSlug: `racing-clinic-${index}`,
          },
        }),
      ),
    )
    expect(results.map((result) => result.status).sort()).toEqual([
      201, 403, 403,
    ])
  })
})
