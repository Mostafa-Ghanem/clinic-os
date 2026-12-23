import { clinics } from "@clinic-os/db/schema/locations"
import { memberships } from "@clinic-os/db/schema/staff"
import { createTestDatabase, type TestDatabase } from "@clinic-os/db/test"
import type { Id } from "@clinic-os/shared/base"
import { CONSENT_ITEM_KEYS } from "@clinic-os/shared/patient-records"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { createApp } from "../../app.ts"
import { type AuthConfig, createIdentity, signIn } from "../auth/instance.ts"

function id(n: number): Id {
  return `018f0f0f-0000-7000-8000-${n.toString(16).padStart(12, "0")}`
}

const CLINIC_A = id(0xc001)
const CLINIC_B = id(0xc002)
const TRUSTED_ORIGIN = "https://clinic.example.test"
const PASSWORD = "Synthetic-lane-password-123"
const authConfig: AuthConfig = {
  trustedOrigin: TRUSTED_ORIGIN,
  secret: "synthetic-lane-secret-with-32-characters-x",
}
const email = (local: string) =>
  `${local}${String.fromCharCode(64)}example.test`
const PDF_BYTES = Uint8Array.from([0x25, 0x50, 0x44, 0x46, 0x2d])

function toCookieHeader(setCookies: readonly string[]): string {
  return setCookies
    .map((cookie) => cookie.split(";", 1)[0] ?? "")
    .filter((pair) => pair.length > 0)
    .join("; ")
}

let testDb: TestDatabase

describe("patient lane composition", () => {
  const cookies: Record<string, string> = {}
  const userIds: Record<string, Id> = {}
  let app: ReturnType<typeof createApp>
  let patientId = ""
  let consentId = ""
  let attachmentId = ""

  const base = () => `/v1/clinics/${CLINIC_A}/patients`

  function json(body: unknown): RequestInit {
    return {
      method: "POST",
      headers: {
        origin: TRUSTED_ORIGIN,
        cookie: cookies.owner ?? "",
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    }
  }

  beforeAll(async () => {
    testDb = await createTestDatabase()
    app = createApp({
      logger: () => {},
      auth: { database: testDb.database, config: authConfig },
      localAttachmentStorage: true,
    })

    const people = [
      ["owner", "مالك"],
      ["secretary", "سكرتيرة"],
      ["owner-b", "مالك ب"],
    ] as const
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      for (const [local, name] of people) {
        const identity = await createIdentity(tx, authConfig, {
          name,
          email: email(`lane-${local}`),
          password: PASSWORD,
        })
        const signed = await signIn(
          tx,
          authConfig,
          { email: identity.email, password: PASSWORD },
          new Headers({ origin: TRUSTED_ORIGIN }),
        )
        cookies[local] = toCookieHeader(signed.cookies)
        userIds[local] = identity.id
      }
    })
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_A)
      await tx.orm
        .insert(clinics)
        .values({ id: CLINIC_A, name: "عيادة اللين", slug: "lane-a" })
      await tx.orm.insert(memberships).values([
        {
          id: id(0xc701),
          clinicId: CLINIC_A,
          userId: userIds.owner ?? "",
          role: "owner",
        },
        {
          id: id(0xc702),
          clinicId: CLINIC_A,
          userId: userIds.secretary ?? "",
          role: "secretary",
        },
      ])
    })
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_B)
      await tx.orm
        .insert(clinics)
        .values({ id: CLINIC_B, name: "عيادة ب", slug: "lane-b" })
      await tx.orm.insert(memberships).values({
        id: id(0xc703),
        clinicId: CLINIC_B,
        userId: userIds["owner-b"] ?? "",
        role: "owner",
      })
    })
  })

  afterAll(async () => {
    await testDb.close()
  })

  it("lets the secretary create a patient that search then finds", async () => {
    const created = await app.request(base(), {
      ...json({
        fullName: "مريض اختبار اللين",
        sex: "unknown",
        birthDate: "2015-01-01",
      }),
      headers: {
        origin: TRUSTED_ORIGIN,
        cookie: cookies.secretary ?? "",
        "content-type": "application/json",
      },
    })
    expect(created.status).toBe(201)
    const body = (await created.json()) as { data: { id: string } }
    patientId = body.data.id

    const search = await app.request(
      `${base()}?q=${encodeURIComponent("مريض اختبار اللين")}`,
      { headers: { cookie: cookies.secretary ?? "" } },
    )
    expect(search.status).toBe(200)
    const list = (await search.json()) as { total: number }
    expect(list.total).toBe(1)
  })

  it("records a five-item consent with a guardian for a known minor", async () => {
    const items = CONSENT_ITEM_KEYS.map((key) => ({ key, accepted: true }))
    const response = await app.request(
      `${base()}/${patientId}/consents`,
      json({ version: 1, items, guardianName: "وصي تجريبي" }),
    )
    expect(response.status).toBe(201)
    const body = (await response.json()) as { data: { id: string } }
    consentId = body.data.id
  })

  it("records no known allergies for the patient", async () => {
    const response = await app.request(
      `${base()}/${patientId}/allergy-status`,
      {
        method: "PUT",
        headers: {
          origin: TRUSTED_ORIGIN,
          cookie: cookies.owner ?? "",
          "content-type": "application/json",
        },
        body: JSON.stringify({ status: "none_known" }),
      },
    )
    expect(response.status).toBe(200)
  })

  it("uploads a PDF and downloads the exact five bytes", async () => {
    const created = await app.request(
      `${base()}/${patientId}/attachments?kind=lab`,
      {
        method: "POST",
        headers: {
          origin: TRUSTED_ORIGIN,
          cookie: cookies.owner ?? "",
          "content-type": "application/pdf",
        },
        body: PDF_BYTES,
      },
    )
    expect(created.status).toBe(201)
    attachmentId = ((await created.json()) as { data: { id: string } }).data.id

    const content = await app.request(
      `${base()}/${patientId}/attachments/${attachmentId}/content`,
      { headers: { cookie: cookies.owner ?? "" } },
    )
    expect(content.status).toBe(200)
    expect(new Uint8Array(await content.arrayBuffer())).toEqual(PDF_BYTES)
  })

  it("forbids the secretary from consent and attachment reads", async () => {
    const consents = await app.request(`${base()}/${patientId}/consents`, {
      headers: { cookie: cookies.secretary ?? "" },
    })
    expect(consents.status).toBe(403)
    const attachments = await app.request(
      `${base()}/${patientId}/attachments`,
      { headers: { cookie: cookies.secretary ?? "" } },
    )
    expect(attachments.status).toBe(403)
  })

  it("answers 404 when clinic B uses clinic A's patient id", async () => {
    const response = await app.request(
      `/v1/clinics/${CLINIC_B}/patients/${patientId}`,
      { headers: { cookie: cookies["owner-b"] ?? "" } },
    )
    expect(response.status).toBe(404)
    expect(consentId).not.toBe("")
    expect(attachmentId).not.toBe("")
  })
})
