import { clinics } from "@clinic-os/db/schema/locations"
import { patients } from "@clinic-os/db/schema/patients"
import { memberships } from "@clinic-os/db/schema/staff"
import { createTestDatabase, type TestDatabase } from "@clinic-os/db/test"
import type { Id } from "@clinic-os/shared/base"
import type { Hono } from "hono"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { createApp } from "../../app.ts"
import type { HttpEnv } from "../../lib/http.ts"
import { type AuthConfig, createIdentity, signIn } from "../auth/instance.ts"
import {
  countAttachments,
  findActivePatientId,
  findAttachment,
  insertAttachment,
  listAttachments,
  lockActivePatientId,
} from "./repo.ts"
import { registerAttachmentRoutes } from "./routes.ts"
import type { AttachmentsRepo } from "./service.ts"
import { createFakePrivateStorage, type PrivateStorage } from "./storage.ts"

function id(n: number): Id {
  return `018f0f0f-0000-7000-8000-${n.toString(16).padStart(12, "0")}`
}

const CLINIC_A = id(0xa001)
const CLINIC_B = id(0xa002)
const PATIENT_A = id(0xa501)
const PATIENT_B = id(0xa502)
const PATIENT_MISSING = id(0xa599)
const TEMP_MEMBERSHIP = id(0xa706)
const TRUSTED_ORIGIN = "https://clinic.example.test"
const PASSWORD = "Synthetic-attachment-password-123"
const MAX_BYTES = 20_971_520
const PDF_SIGNATURE = [0x25, 0x50, 0x44, 0x46, 0x2d] // %PDF-
const authConfig: AuthConfig = {
  trustedOrigin: TRUSTED_ORIGIN,
  secret: "synthetic-attachment-secret-with-32-characters",
}
const email = (local: string) =>
  `${local}${String.fromCharCode(64)}example.test`
const base = `/v1/clinics/${CLINIC_A}/patients/${PATIENT_A}/attachments`
const clockNow = Date.parse("2026-12-23T10:00:00.000Z")

function toCookieHeader(setCookies: readonly string[]): string {
  return setCookies
    .map((cookie) => cookie.split(";", 1)[0] ?? "")
    .filter((pair) => pair.length > 0)
    .join("; ")
}

// A synthetic PDF: the real signature followed by zero fill to the given size.
function pdf(size: number): Uint8Array {
  const bytes = new Uint8Array(size)
  bytes.set(PDF_SIGNATURE)
  return bytes
}

// Streams the body without a declared length; highWaterMark 0 means no pull
// happens until the route reads.
function streamOf(
  bytes: Uint8Array,
  onPull?: () => void,
): ReadableStream<Uint8Array> {
  let offset = 0
  return new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        onPull?.()
        if (offset >= bytes.byteLength) {
          controller.close()
          return
        }
        const next = bytes.subarray(offset, offset + 1024 * 1024)
        offset += next.byteLength
        controller.enqueue(next)
      },
    },
    { highWaterMark: 0 },
  )
}

let testDb: TestDatabase
let counter = 0xb000

function nextId(): Id {
  counter += 1
  return id(counter)
}

describe("attachment HTTP routes", () => {
  const cookies: Record<string, string> = {}
  const userIds: Record<string, Id> = {}

  function buildApp(
    storage: PrivateStorage | undefined,
    repo?: AttachmentsRepo,
  ): Hono<HttpEnv> {
    return createApp({
      logger: () => {},
      mountFeatures: (instance: Hono<HttpEnv>) => {
        registerAttachmentRoutes(
          instance,
          {
            database: testDb.database,
            config: authConfig,
            clock: () => new Date(clockNow),
            newId: nextId,
            repo,
          },
          storage,
        )
      },
    })
  }

  async function upload(
    app: Hono<HttpEnv>,
    options: {
      cookie?: string | null
      origin?: string | null
      query?: string
      contentType?: string
      contentLength?: string
      body: Uint8Array | ReadableStream<Uint8Array>
      patientPath?: string
      kind?: string
    },
  ) {
    const headers = new Headers({
      "content-type": options.contentType ?? "application/pdf",
    })
    if (options.origin !== null) {
      headers.set("origin", options.origin ?? TRUSTED_ORIGIN)
    }
    if (options.cookie !== null && options.cookie !== undefined) {
      headers.set("cookie", options.cookie)
    } else if (options.cookie === undefined) {
      headers.set("cookie", cookies.doctor ?? "")
    }
    if (options.contentLength !== undefined) {
      headers.set("content-length", options.contentLength)
    }
    const init: RequestInit & { duplex?: "half" } = {
      method: "POST",
      headers,
      body: options.body as BodyInit,
    }
    if (options.body instanceof ReadableStream) init.duplex = "half"
    const path = options.patientPath ?? base
    return app.request(
      `${path}?kind=${options.kind ?? "lab"}${options.query ?? ""}`,
      init,
    )
  }

  async function count(sql: string, params: unknown[]): Promise<number> {
    const result = await testDb.admin.query<{ n: string }>(sql, params)
    return Number(result.rows[0]?.n ?? 0)
  }

  async function attachmentRows(): Promise<number> {
    return count(
      "SELECT count(*)::text AS n FROM attachments WHERE clinic_id = $1",
      [CLINIC_A],
    )
  }

  async function accessRows(source: string): Promise<number> {
    return count(
      "SELECT count(*)::text AS n FROM audit_log WHERE clinic_id = $1 AND entity = 'medical_file_view' AND diff_json ->> 'source' = $2",
      [CLINIC_A, source],
    )
  }

  beforeAll(async () => {
    testDb = await createTestDatabase()
    const people = [
      ["doctor", "طبيب"],
      ["secretary", "سكرتيرة"],
      ["temp", "طبيب مؤقت"],
      ["owner-b", "مالك ب"],
    ] as const
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      for (const [local, name] of people) {
        const identity = await createIdentity(tx, authConfig, {
          name,
          email: email(`att-${local}`),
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
        .values({ id: CLINIC_A, name: "عيادة أ", slug: "att-a" })
      await tx.orm.insert(memberships).values([
        {
          id: id(0xa701),
          clinicId: CLINIC_A,
          userId: userIds.doctor ?? "",
          role: "doctor",
        },
        {
          id: id(0xa702),
          clinicId: CLINIC_A,
          userId: userIds.secretary ?? "",
          role: "secretary",
        },
        {
          id: TEMP_MEMBERSHIP,
          clinicId: CLINIC_A,
          userId: userIds.temp ?? "",
          role: "doctor",
        },
      ])
      await tx.orm.insert(patients).values({
        id: PATIENT_A,
        clinicId: CLINIC_A,
        fullName: "مريض",
        fullNameNormalized: "مريض",
        sex: "unknown",
      })
    })
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_B)
      await tx.orm
        .insert(clinics)
        .values({ id: CLINIC_B, name: "عيادة ب", slug: "att-b" })
      await tx.orm.insert(memberships).values({
        id: id(0xa705),
        clinicId: CLINIC_B,
        userId: userIds["owner-b"] ?? "",
        role: "owner",
      })
      await tx.orm.insert(patients).values({
        id: PATIENT_B,
        clinicId: CLINIC_B,
        fullName: "مريض ب",
        fullNameNormalized: "مريض ب",
        sex: "unknown",
      })
    })
  })

  afterAll(async () => {
    await testDb.close()
  })

  it("stores a valid PDF, lists it and returns the exact bytes", async () => {
    const storage = createFakePrivateStorage()
    const app = buildApp(storage)
    const bytes = pdf(5)

    const created = await upload(app, { body: bytes })
    expect(created.status).toBe(201)
    const createdBody = (await created.json()) as {
      data: { id: string; size: number; mime: string }
    }
    expect(createdBody.data.size).toBe(5)
    expect(createdBody.data.mime).toBe("application/pdf")
    expect(JSON.stringify(createdBody)).not.toContain("storageKey")
    expect(created.headers.get("location")).toBe(
      `${base}/${createdBody.data.id}/content`,
    )
    expect(storage.usedBytes()).toBe(5)

    const listed = await app.request(base, {
      headers: { cookie: cookies.doctor ?? "" },
    })
    expect(listed.status).toBe(200)
    const list = (await listed.json()) as {
      data: { size: number }[]
      total: number
    }
    expect(list.total).toBeGreaterThanOrEqual(1)
    expect(list.data.map((row) => row.size)).toContain(5)

    const content = await app.request(
      `${base}/${createdBody.data.id}/content`,
      { headers: { cookie: cookies.doctor ?? "" } },
    )
    expect(content.status).toBe(200)
    expect(content.headers.get("content-type")).toBe("application/pdf")
    expect(content.headers.get("content-disposition")).toBe(
      'attachment; filename="attachment.pdf"',
    )
    expect(content.headers.get("x-content-type-options")).toBe("nosniff")
    expect(content.headers.get("x-frame-options")).toBe("DENY")
    expect(content.headers.get("cache-control")).toBe("no-store")
    expect(new Uint8Array(await content.arrayBuffer())).toEqual(bytes)
  })

  it("records one access row for each list and each download", async () => {
    const storage = createFakePrivateStorage()
    const app = buildApp(storage)
    const created = await upload(app, { body: pdf(5) })
    const { data } = (await created.json()) as { data: { id: string } }

    const listBefore = await accessRows("attachment_list")
    const downloadBefore = await accessRows("attachment_download")
    await app.request(base, { headers: { cookie: cookies.doctor ?? "" } })
    await app.request(`${base}/${data.id}/content`, {
      headers: { cookie: cookies.doctor ?? "" },
    })

    expect(await accessRows("attachment_list")).toBe(listBefore + 1)
    expect(await accessRows("attachment_download")).toBe(downloadBefore + 1)
  })

  it("accepts exactly the maximum size", async () => {
    const storage = createFakePrivateStorage()
    const app = buildApp(storage)
    const response = await upload(app, { body: pdf(MAX_BYTES) })
    expect(response.status).toBe(201)
    expect(storage.usedBytes()).toBe(MAX_BYTES)
  })

  it("rejects one byte over the maximum streamed without Content-Length", async () => {
    const storage = createFakePrivateStorage()
    const app = buildApp(storage)
    const response = await upload(app, {
      body: streamOf(pdf(MAX_BYTES + 1)),
    })
    expect(response.status).toBe(400)
    expect(storage.usedBytes()).toBe(0)
  })

  it("does not let a smaller declared Content-Length bypass the limit", async () => {
    const storage = createFakePrivateStorage()
    const app = buildApp(storage)
    const response = await upload(app, {
      body: streamOf(pdf(MAX_BYTES + 1)),
      contentLength: "5",
    })
    expect(response.status).toBe(400)
    expect(storage.usedBytes()).toBe(0)
  })

  it("rejects a wrong Origin before reading the body", async () => {
    const storage = createFakePrivateStorage()
    const app = buildApp(storage)
    let pulls = 0
    const response = await upload(app, {
      origin: "https://evil.example.test",
      body: streamOf(pdf(5), () => {
        pulls += 1
      }),
    })
    expect(response.status).toBe(403)
    expect(pulls).toBe(0)
    expect(storage.usedBytes()).toBe(0)
  })

  it("requires a session cookie", async () => {
    const storage = createFakePrivateStorage()
    const app = buildApp(storage)
    const response = await upload(app, { cookie: null, body: pdf(5) })
    expect(response.status).toBe(401)
    expect(storage.usedBytes()).toBe(0)
  })

  it("forbids a secretary from uploading or listing", async () => {
    const storage = createFakePrivateStorage()
    const app = buildApp(storage)
    const posted = await upload(app, {
      cookie: cookies.secretary ?? "",
      body: pdf(5),
    })
    expect(posted.status).toBe(403)
    const listed = await app.request(base, {
      headers: { cookie: cookies.secretary ?? "" },
    })
    expect(listed.status).toBe(403)
    expect(storage.usedBytes()).toBe(0)
  })

  it("answers 404 for patients outside the clinic and missing patients", async () => {
    const storage = createFakePrivateStorage()
    const app = buildApp(storage)
    const missing = await upload(app, {
      body: pdf(5),
      patientPath: `/v1/clinics/${CLINIC_A}/patients/${PATIENT_MISSING}/attachments`,
    })
    expect(missing.status).toBe(404)
    const foreign = await upload(app, {
      body: pdf(5),
      patientPath: `/v1/clinics/${CLINIC_A}/patients/${PATIENT_B}/attachments`,
    })
    expect(foreign.status).toBe(404)
    expect(storage.usedBytes()).toBe(0)
  })

  it("rejects repeated or unknown query parameters before any write", async () => {
    const storage = createFakePrivateStorage()
    const app = buildApp(storage)
    const repeated = await upload(app, { body: pdf(5), query: "&kind=lab" })
    expect(repeated.status).toBe(400)
    const unknown = await upload(app, { body: pdf(5), kind: "unknown" })
    expect(unknown.status).toBe(400)
    expect(storage.usedBytes()).toBe(0)
  })

  it("removes the staged object when membership is revoked after staging", async () => {
    const inner = createFakePrivateStorage()
    const revokingStorage: PrivateStorage = {
      put: async (key, bytes) => {
        await inner.put(key, bytes)
        await testDb.admin.query("DELETE FROM memberships WHERE id = $1", [
          TEMP_MEMBERSHIP,
        ])
      },
      get: (key) => inner.get(key),
      remove: (key) => inner.remove(key),
    }
    const app = buildApp(revokingStorage)
    const rowsBefore = await attachmentRows()

    const response = await upload(app, {
      cookie: cookies.temp ?? "",
      body: pdf(5),
    })

    expect(response.status).toBe(403)
    expect(inner.usedBytes()).toBe(0)
    expect(await attachmentRows()).toBe(rowsBefore)
  })

  it("removes the staged object and writes no metadata when the audit write fails", async () => {
    const storage = createFakePrivateStorage()
    const failingRepo: AttachmentsRepo = {
      findActivePatientId,
      lockActivePatientId,
      insertAttachment,
      findAttachment,
      countAttachments,
      listAttachments,
      insertAttachmentAudit: async () => {
        throw new Error("audit unavailable")
      },
    }
    const app = buildApp(storage, failingRepo)
    const rowsBefore = await attachmentRows()

    const response = await upload(app, { body: pdf(5) })

    expect(response.status).toBe(500)
    expect(storage.usedBytes()).toBe(0)
    expect(await attachmentRows()).toBe(rowsBefore)
  })

  it("answers 404 for bytes missing after restart and keeps the access row", async () => {
    const before = createFakePrivateStorage()
    const created = await upload(buildApp(before), { body: pdf(5) })
    const { data } = (await created.json()) as { data: { id: string } }

    const restarted = buildApp(createFakePrivateStorage())
    const downloadBefore = await accessRows("attachment_download")
    const response = await restarted.request(`${base}/${data.id}/content`, {
      headers: { cookie: cookies.doctor ?? "" },
    })

    expect(response.status).toBe(404)
    expect(await accessRows("attachment_download")).toBe(downloadBefore + 1)
  })

  it("serves no route when no storage is injected", async () => {
    const app = buildApp(undefined)
    const listed = await app.request(base, {
      headers: { cookie: cookies.doctor ?? "" },
    })
    expect(listed.status).toBe(404)
    const posted = await upload(app, { body: pdf(5) })
    expect(posted.status).toBe(404)
  })
})
