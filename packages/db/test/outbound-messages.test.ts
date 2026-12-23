import { afterAll, beforeAll, describe, expect, it } from "vitest"
import {
  createTestDatabase,
  getSqlState,
  type TestDatabase,
} from "./database.ts"
import {
  verifyAllTenantTables,
  verifyIsolationWithoutRls,
  verifyTenantIsolation,
} from "./isolation.ts"

const A = "018f0f0f-0000-7000-8000-000000000001"
const B = "018f0f0f-0000-7000-8000-000000000002"
const CA = "018f0f0f-0000-7000-8000-000000000101"
const CB = "018f0f0f-0000-7000-8000-000000000102"
const MA = "018f0f0f-0000-7000-8000-000000000201"
const MB = "018f0f0f-0000-7000-8000-000000000202"
const MC = "018f0f0f-0000-7000-8000-000000000203"
const PHONE = "+201012345678"
const id = (n: number) =>
  `018f0f0f-0000-7000-8000-${String(n).padStart(12, "0")}`

async function seedAppointment(
  db: TestDatabase,
  clinic: string,
  offset: number,
): Promise<string> {
  const user = id(offset + 1)
  const membership = id(offset + 2)
  const provider = id(offset + 3)
  const branch = id(offset + 4)
  const patient = id(offset + 5)
  const service = id(offset + 6)
  const appointment = id(offset + 7)
  await db.admin.query(
    "INSERT INTO users (id,name,email) VALUES ($1,'Synthetic User',$2)",
    [user, `synthetic${offset}@example.test`],
  )
  await db.admin.query(
    "INSERT INTO memberships (id,clinic_id,user_id,role) VALUES ($1,$2,$3,'owner')",
    [membership, clinic, user],
  )
  await db.admin.query(
    "INSERT INTO providers (id,clinic_id,user_id,display_name) VALUES ($1,$2,$3,'Synthetic Provider')",
    [provider, clinic, user],
  )
  await db.admin.query(
    "INSERT INTO branches (id,clinic_id,name) VALUES ($1,$2,'Synthetic Branch')",
    [branch, clinic],
  )
  await db.admin.query(
    "INSERT INTO patients (id,clinic_id,full_name,full_name_normalized,sex) VALUES ($1,$2,'Synthetic Patient','synthetic patient','unknown')",
    [patient, clinic],
  )
  await db.admin.query(
    "INSERT INTO services (id,clinic_id,name_ar,kind,duration_min,price_piastres) VALUES ($1,$2,'خدمة تجريبية','consultation',30,0)",
    [service, clinic],
  )
  await db.admin.query(
    "INSERT INTO appointments (id,clinic_id,patient_id,provider_id,service_id,branch_id,starts_at,ends_at,status,source,booking_code) VALUES ($1,$2,$3,$4,$5,$6,'2030-01-01T10:00:00Z','2030-01-01T10:30:00Z','confirmed','online',$7)",
    [
      appointment,
      clinic,
      patient,
      provider,
      service,
      branch,
      offset === 1000 ? "AAAAAAAAAAAA" : "BBBBBBBBBBBB",
    ],
  )
  return appointment
}

describe("outbound messages", () => {
  let db: TestDatabase
  beforeAll(async () => {
    db = await createTestDatabase()
    await db.admin.query(
      "INSERT INTO clinics (id,name,slug) VALUES ($1,'Synthetic A','synthetic-a'),($2,'Synthetic B','synthetic-b')",
      [A, B],
    )
    await seedAppointment(db, A, 1000)
    await seedAppointment(db, B, 2000)
    await db.admin.query(
      "INSERT INTO booking_phone_challenges (id,clinic_id,phone_e164,secret_digest,expires_at) VALUES ($1,$2,$5,$6,now()+interval '5 minutes'),($3,$4,$5,$6,now()+interval '5 minutes')",
      [CA, A, CB, B, PHONE, Buffer.alloc(32, 0xaa)],
    )
    await db.admin.query(
      "INSERT INTO outbound_messages (id,clinic_id,phone_challenge_id,kind,channel,to_e164,idempotency_key,scheduled_at) VALUES ($1,$2,$3,'phone_otp','chat',$7,'key',now()),($4,$5,$6,'phone_otp','chat',$7,'key',now())",
      [MA, A, CA, MB, B, CB, PHONE],
    )
  })
  afterAll(async () => {
    await db?.close()
  })

  it("enforces tenant scope and non-owner grants", async () => {
    await verifyTenantIsolation(db, {
      table: "outbound_messages",
      clinicA: A,
      clinicB: B,
      rowIdA: MA,
      rowIdB: MB,
      foreignInsert: {
        id: MC,
        clinic_id: B,
        phone_challenge_id: CB,
        kind: "phone_otp",
        channel: "sms",
        to_e164: PHONE,
        idempotency_key: "foreign",
        scheduled_at: "2030-01-01T00:00:00Z",
      },
    })
    await verifyIsolationWithoutRls(db, "outbound_messages", [MA, MB])
    await verifyAllTenantTables(db)
  })

  it("keeps channel-scoped keys durable across deletion", async () => {
    const insert = (id: string, channel: string, key: string, challenge = CA) =>
      db.admin.query(
        "INSERT INTO outbound_messages (id,clinic_id,phone_challenge_id,kind,channel,to_e164,idempotency_key,scheduled_at) VALUES ($1,$2,$3,'phone_otp',$4,$5,$6,now())",
        [id, A, challenge, channel, PHONE, key],
      )
    await insert(MC, "sms", "key")
    await db.admin.query(
      "UPDATE outbound_messages SET deleted_at=now() WHERE id=$1",
      [MA],
    )
    await expect(
      insert("018f0f0f-0000-7000-8000-000000000204", "chat", "key"),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23505")
    await expect(
      insert("018f0f0f-0000-7000-8000-000000000204", "bad", "new"),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23514")
    await expect(
      insert("018f0f0f-0000-7000-8000-000000000204", "chat", "new", CB),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23503")
    await expect(
      db.admin.query(
        "UPDATE outbound_messages SET status='unknown' WHERE id=$1",
        [MA],
      ),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23514")
  })

  it("rejects invalid OTP shape, destination, and duplicate provider IDs per channel", async () => {
    for (const [fragment, code] of [
      ["kind='booking_confirmation'", "23514"],
      ["to_e164='bad'", "23514"],
      ["phone_challenge_id=NULL", "23514"],
    ] as const) {
      await expect(
        db.admin.query(`UPDATE outbound_messages SET ${fragment} WHERE id=$1`, [
          MA,
        ]),
      ).rejects.toSatisfy((error: unknown) => getSqlState(error) === code)
    }
    await db.admin.query(
      "UPDATE outbound_messages SET provider_msg_id='provider-one' WHERE id=$1",
      [MA],
    )
    await db.admin.query(
      "UPDATE outbound_messages SET provider_msg_id='provider-one' WHERE id=$1",
      [MC],
    )
    await expect(
      db.admin.query(
        "INSERT INTO outbound_messages (id,clinic_id,phone_challenge_id,kind,channel,to_e164,idempotency_key,scheduled_at,provider_msg_id) VALUES ($1,$2,$3,'phone_otp','chat',$4,'third',now(),'provider-one')",
        ["018f0f0f-0000-7000-8000-000000000205", A, CA, PHONE],
      ),
    ).rejects.toSatisfy((error: unknown) => getSqlState(error) === "23505")
  })

  it("requires appointment, challenge, and template references from the same clinic", async () => {
    const appointmentA = id(1007)
    const appointmentB = id(2007)
    const templateB = id(3001)
    await db.admin.query(
      "INSERT INTO message_templates (id,clinic_id,kind,locale,body) VALUES ($1,$2,'booking_confirmation','ar','تم الحجز')",
      [templateB, B],
    )
    const insert = (
      messageId: string,
      appointment: string | null,
      template: string | null,
      kind = "booking_confirmation",
    ) =>
      db.admin.query(
        "INSERT INTO outbound_messages (id,clinic_id,appointment_id,template_id,kind,channel,to_e164,idempotency_key,scheduled_at) VALUES ($1,$2,$3,$4,$5,'chat',$6,$7,now())",
        [messageId, A, appointment, template, kind, PHONE, messageId],
      )
    await insert(id(3002), appointmentA, null)
    for (const [appointment, template, kind, code] of [
      [null, null, "booking_confirmation", "23514"],
      [appointmentB, null, "booking_confirmation", "23503"],
      [appointmentA, templateB, "booking_confirmation", "23503"],
      [appointmentA, null, "phone_otp", "23514"],
    ] as const) {
      await expect(
        insert(id(3003), appointment, template, kind),
      ).rejects.toSatisfy((error: unknown) => getSqlState(error) === code)
    }
  })
})
