import { afterAll, beforeAll, describe, expect, it } from "vitest"
import {
  createSecurityWorld,
  type SecurityWorld,
  slotAt,
  type WorldUser,
  worldId,
} from "../../../test/security-world.ts"

interface Item {
  readonly id: string
  readonly appointmentId: string
  readonly newPatientId: string
  readonly matchedPatientId: string
  readonly status: string
  readonly phoneE164: string | null
  readonly phoneChanged: boolean
  readonly matchedPatientBirthDate: string | null
}

describe("linking an online booking to an existing file", () => {
  let world: SecurityWorld
  let next = 0
  let sequence = 7000

  beforeAll(async () => {
    world = await createSecurityWorld()
  })
  afterAll(async () => world?.close())

  const addPatient = async (phone: string) => {
    const id = worldId(sequence++)
    await world.query(
      `INSERT INTO patients (id, clinic_id, full_name, full_name_normalized, sex, phone_e164, birth_date)
       VALUES ($1, $2, 'مريض قديم', 'مريض قديم', 'unknown', $3, '1980-05-17')`,
      [id, world.clinicA.clinic, phone],
    )
    return id
  }

  const base = () => `/v1/clinics/${world.clinicA.clinic}/booking-phone-matches`
  const list = async () => {
    const response = await world.call("GET", base(), {
      user: world.users.secretary,
    })
    expect(response.status).toBe(200)
    return (response.body as { data: Item[] }).data
  }
  const resolve = async (
    id: string,
    action: string,
    user: WorldUser = world.users.secretary,
  ) => {
    const response = await world.call("POST", `${base()}/${id}/resolve`, {
      user,
      body: { action },
    })
    const error = (
      response.body as { error?: { details?: { code: string }[] } }
    ).error
    return { status: response.status, reason: error?.details?.[0]?.code }
  }

  // Books online with a phone that existing files already use.
  const setUp = async (existing = 1) => {
    next += 1
    const phone = `+20103333${String(next).padStart(4, "0")}`
    const known: string[] = []
    for (let count = 0; count < existing; count += 1) {
      known.push(await addPatient(phone))
    }
    const booked = await world.book(phone, slotAt(next), `203.0.113.${next}`)
    expect(booked.status).toBe(201)
    const items = (await list()).filter((item) =>
      known.includes(item.matchedPatientId),
    )
    expect(items).toHaveLength(existing)
    const item = items[0]
    if (item === undefined) throw new Error("Missing match fixture")
    return { phone, known, items, item }
  }

  const patientOf = async (appointmentId: string) => {
    const { rows } = await world.query<{ patient_id: string }>(
      "SELECT patient_id FROM appointments WHERE id = $1",
      [appointmentId],
    )
    return rows[0]?.patient_id
  }

  const addVisit = (item: Item, patientId: string) =>
    world.query(
      `INSERT INTO visits (id, clinic_id, patient_id, provider_id, appointment_id)
       VALUES ($1, $2, $3, $4, $5)`,
      [
        worldId(sequence++),
        world.clinicA.clinic,
        patientId,
        world.clinicA.provider,
        item.appointmentId,
      ],
    )

  it("shows reception a second identifier and warns about a changed phone", async () => {
    const { phone, item, known } = await setUp()
    expect(item).toMatchObject({
      phoneE164: phone,
      phoneChanged: false,
      matchedPatientBirthDate: "1980-05-17",
    })
    await world.query(
      "UPDATE patients SET phone_e164 = '+201099999901' WHERE id = $1",
      [known[0]],
    )
    const changed = (await list()).find((row) => row.id === item.id)
    expect(changed?.phoneChanged).toBe(true)
  })

  it("refuses to link after the existing file's phone changed", async () => {
    const { item, known } = await setUp()
    await world.query(
      "UPDATE patients SET phone_e164 = '+201099999902' WHERE id = $1",
      [known[0]],
    )
    expect(await resolve(item.id, "link")).toEqual({
      status: 409,
      reason: "phone_changed",
    })
    expect(await patientOf(item.appointmentId)).toBe(item.newPatientId)
  })

  it("refuses to link a cancelled appointment but still lets reception clear it", async () => {
    const { item } = await setUp()
    await world.query(
      "UPDATE appointments SET status = 'cancelled' WHERE id = $1",
      [item.appointmentId],
    )
    expect(await resolve(item.id, "link")).toEqual({
      status: 409,
      reason: "appointment_closed",
    })
    expect((await resolve(item.id, "dismiss")).status).toBe(200)
  })

  it("answers 409, not 500, once a visit or a charge exists", async () => {
    const withVisit = await setUp()
    await addVisit(withVisit.item, withVisit.item.newPatientId)
    expect(await resolve(withVisit.item.id, "link")).toEqual({
      status: 409,
      reason: "has_records",
    })

    const withCharge = await setUp()
    await world.query(
      `INSERT INTO charges (id, clinic_id, patient_id, request_key, appointment_id, service_id, amount_piastres, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, 10000, $7)`,
      [
        worldId(sequence++),
        world.clinicA.clinic,
        withCharge.item.newPatientId,
        worldId(sequence++),
        withCharge.item.appointmentId,
        world.clinicA.service,
        world.users.secretary.id,
      ],
    )
    expect(await resolve(withCharge.item.id, "link")).toEqual({
      status: 409,
      reason: "has_records",
    })
  })

  // The form's key includes the patient, so the booking cannot move.
  it("answers 409 once a pre-visit form exists", async () => {
    const { item } = await setUp()
    await world.query(
      `INSERT INTO previsit_forms (id, clinic_id, appointment_id, patient_id, token_digest, expires_at, created_by)
       VALUES ($1, $2, $3, $4, sha256('synthetic'), now() + interval '1 day', $5)`,
      [
        worldId(sequence++),
        world.clinicA.clinic,
        item.appointmentId,
        item.newPatientId,
        world.users.secretary.id,
      ],
    )
    expect(await resolve(item.id, "link")).toEqual({
      status: 409,
      reason: "has_records",
    })
  })

  it("undoes a link, reopens every match it closed, and audits it", async () => {
    const { items, item } = await setUp(2)
    expect((await resolve(item.id, "link")).status).toBe(200)
    expect(await patientOf(item.appointmentId)).toBe(item.matchedPatientId)
    const linked = (await list()).filter(
      (row) => row.appointmentId === item.appointmentId,
    )
    expect(linked.map((row) => [row.id, row.status])).toEqual([
      [item.id, "linked"],
    ])

    expect((await resolve(item.id, "undo", world.users.doctor)).status).toBe(
      403,
    )
    expect((await resolve(item.id, "undo")).status).toBe(200)
    expect(await patientOf(item.appointmentId)).toBe(item.newPatientId)
    const reopened = (await list()).filter(
      (row) => row.appointmentId === item.appointmentId,
    )
    expect(reopened.map((row) => row.status)).toEqual(["pending", "pending"])
    expect(reopened.map((row) => row.id).sort()).toEqual(
      items.map((row) => row.id).sort(),
    )
    const { rows } = await world.query<{ actor_id: string }>(
      `SELECT actor_id FROM audit_log
       WHERE entity_id = $1 AND diff_json->>'source' = 'reception_phone_match_undo'`,
      [item.appointmentId],
    )
    expect(rows).toEqual([{ actor_id: world.users.secretary.id }])
    expect(await resolve(item.id, "undo")).toEqual({
      status: 409,
      reason: "not_resolved",
    })
  })

  it("undoes a dismissal, and refuses to undo a link once records exist", async () => {
    const { item } = await setUp()
    expect((await resolve(item.id, "dismiss")).status).toBe(200)
    expect(await resolve(item.id, "link")).toEqual({
      status: 409,
      reason: "already_resolved",
    })
    expect((await resolve(item.id, "undo")).status).toBe(200)
    expect((await resolve(item.id, "link")).status).toBe(200)
    await addVisit(item, item.matchedPatientId)
    expect(await resolve(item.id, "undo")).toEqual({
      status: 409,
      reason: "has_records",
    })
    expect(await patientOf(item.appointmentId)).toBe(item.matchedPatientId)
  })
})
