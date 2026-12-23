import { clinics } from "@clinic-os/db/schema/locations"
import { patients } from "@clinic-os/db/schema/patients"
import { memberships, users } from "@clinic-os/db/schema/staff"
import { createTestDatabase, type TestDatabase } from "@clinic-os/db/test"
import { attachmentSchema } from "@clinic-os/shared/patient-records"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import {
  countAttachments,
  findActivePatientId,
  findAttachment,
  insertAttachment,
  insertAttachmentAudit,
  listAttachments,
  lockActivePatientId,
} from "./repo.ts"
import {
  type AttachmentsRepo,
  createAttachmentsService,
  createPendingRemovals,
  type StorageCleanupEvent,
} from "./service.ts"
import {
  createFakePrivateStorage,
  type PrivateStorage,
  StorageKeyExistsError,
} from "./storage.ts"

const CLINIC_A = "018f0f0f-0000-7000-8000-00000000e001"
const CLINIC_B = "018f0f0f-0000-7000-8000-00000000f001"

const USER_A = "018f0f0f-0000-7000-8000-00000000e101"
const USER_B = "018f0f0f-0000-7000-8000-00000000f101"
const USER_C = "018f0f0f-0000-7000-8000-00000000e102"

const MEM_A = "018f0f0f-0000-7000-8000-00000000e201"
const MEM_B = "018f0f0f-0000-7000-8000-00000000f201"
const MEM_C_INACTIVE = "018f0f0f-0000-7000-8000-00000000e202"

const PATIENT_A1 = "018f0f0f-0000-7000-8000-00000000e301"
const PATIENT_A2 = "018f0f0f-0000-7000-8000-00000000e302"
const PATIENT_B1 = "018f0f0f-0000-7000-8000-00000000f301"
const PATIENT_ISO_1 = "018f0f0f-0000-7000-8000-00000000e303"
const PATIENT_ISO_2 = "018f0f0f-0000-7000-8000-00000000e304"
const PATIENT_ORDER = "018f0f0f-0000-7000-8000-00000000e305"
const PATIENT_GONE = "018f0f0f-0000-7000-8000-00000000e306"

const MAX_BYTES = 20_971_520
const T1 = new Date("2026-12-23T10:00:00.000Z")
const T2 = new Date("2026-12-23T10:05:00.000Z")

const email = (local: string) =>
  `${local}${String.fromCharCode(64)}example.test`

const UUID_V7 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

function makeIdGenerator(prefixHex: string): () => string {
  let counter = 1
  return () => {
    const suffix = counter.toString(16).padStart(4, "0")
    counter += 1
    return `018f0f0f-0000-7000-8000-${prefixHex}${suffix}`
  }
}

function bytesOf(...values: number[]): Uint8Array {
  return Uint8Array.from(values)
}

function pdfOfSize(size: number): Uint8Array {
  const bytes = new Uint8Array(size)
  bytes.set([0x25, 0x50, 0x44, 0x46, 0x2d])
  return bytes
}

const JPEG_BYTES = bytesOf(0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10)
const PNG_BYTES = bytesOf(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00)

function expectAppError(code: string, status: number) {
  return { code, status }
}

describe("attachments fake storage", () => {
  it("copies bytes on put and get so later mutation cannot change stored bytes", async () => {
    const storage = createFakePrivateStorage()
    const key = "018f0f0f-0000-7000-8000-000000000001"
    const input = pdfOfSize(8)
    await storage.put(key, input)
    input[0] = 0

    const first = await storage.get(key)
    expect(first?.[0]).toBe(0x25)
    if (first !== undefined) first[0] = 0
    const second = await storage.get(key)
    expect(second?.[0]).toBe(0x25)
  })

  it("fails a duplicate key without overwriting the stored bytes", async () => {
    const storage = createFakePrivateStorage()
    const key = "018f0f0f-0000-7000-8000-000000000002"
    await storage.put(key, pdfOfSize(5))
    await expect(storage.put(key, bytesOf(1, 2, 3))).rejects.toBeInstanceOf(
      StorageKeyExistsError,
    )
    expect(await storage.get(key)).toEqual(pdfOfSize(5))
  })

  it("rejects keys that are not server-generated UUIDv7 values", async () => {
    const storage = createFakePrivateStorage()
    await expect(storage.put("../escape", bytesOf(1))).rejects.toThrow(
      "Invalid storage object key",
    )
    await expect(storage.get("a/b")).rejects.toThrow(
      "Invalid storage object key",
    )
  })

  it("fits three max-size objects, fails the fourth with 429, and frees space on remove", async () => {
    const storage = createFakePrivateStorage()
    const keys = [
      "018f0f0f-0000-7000-8000-000000000011",
      "018f0f0f-0000-7000-8000-000000000012",
      "018f0f0f-0000-7000-8000-000000000013",
      "018f0f0f-0000-7000-8000-000000000014",
    ]
    const max = pdfOfSize(MAX_BYTES)
    await storage.put(keys[0] ?? "", max)
    await storage.put(keys[1] ?? "", max)
    await storage.put(keys[2] ?? "", max)
    expect(storage.usedBytes()).toBe(3 * MAX_BYTES)

    await expect(storage.put(keys[3] ?? "", max)).rejects.toMatchObject(
      expectAppError("RATE_LIMITED", 429),
    )

    await storage.remove(keys[0] ?? "")
    await storage.remove(keys[0] ?? "")
    expect(storage.usedBytes()).toBe(2 * MAX_BYTES)
    await storage.put(keys[3] ?? "", max)
    expect(storage.usedBytes()).toBe(3 * MAX_BYTES)
  })
})

describe("attachments service", () => {
  let testDb: TestDatabase

  beforeAll(async () => {
    testDb = await createTestDatabase()

    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      await tx.orm.insert(users).values([
        { id: USER_A, name: "موظف أ", email: email("attach-a") },
        { id: USER_B, name: "موظف ب", email: email("attach-b") },
        { id: USER_C, name: "موظف ج", email: email("attach-c") },
      ])
    })

    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_A)
      await tx.orm.insert(clinics).values({
        id: CLINIC_A,
        name: "عيادة المرفقات أ",
        slug: "attach-demo-a",
      })
      await tx.orm.insert(memberships).values([
        {
          id: MEM_A,
          clinicId: CLINIC_A,
          userId: USER_A,
          role: "secretary",
          active: true,
        },
        {
          id: MEM_C_INACTIVE,
          clinicId: CLINIC_A,
          userId: USER_C,
          role: "secretary",
          active: false,
        },
      ])
      await tx.orm.insert(patients).values([
        {
          id: PATIENT_A1,
          clinicId: CLINIC_A,
          fullName: "مريض أ1",
          fullNameNormalized: "مريض أ1",
          sex: "unknown",
        },
        {
          id: PATIENT_A2,
          clinicId: CLINIC_A,
          fullName: "مريض أ2",
          fullNameNormalized: "مريض أ2",
          sex: "unknown",
        },
        {
          id: PATIENT_ISO_1,
          clinicId: CLINIC_A,
          fullName: "عزل 1",
          fullNameNormalized: "عزل 1",
          sex: "unknown",
        },
        {
          id: PATIENT_ISO_2,
          clinicId: CLINIC_A,
          fullName: "عزل 2",
          fullNameNormalized: "عزل 2",
          sex: "unknown",
        },
        {
          id: PATIENT_ORDER,
          clinicId: CLINIC_A,
          fullName: "ترتيب",
          fullNameNormalized: "ترتيب",
          sex: "unknown",
        },
        {
          id: PATIENT_GONE,
          clinicId: CLINIC_A,
          fullName: "محذوف",
          fullNameNormalized: "محذوف",
          sex: "unknown",
        },
      ])
    })

    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", CLINIC_B)
      await tx.orm.insert(clinics).values({
        id: CLINIC_B,
        name: "عيادة المرفقات ب",
        slug: "attach-demo-b",
      })
      await tx.orm.insert(memberships).values({
        id: MEM_B,
        clinicId: CLINIC_B,
        userId: USER_B,
        role: "secretary",
        active: true,
      })
      await tx.orm.insert(patients).values({
        id: PATIENT_B1,
        clinicId: CLINIC_B,
        fullName: "مريض ب1",
        fullNameNormalized: "مريض ب1",
        sex: "unknown",
      })
    })
  })

  afterAll(async () => {
    await testDb?.close()
  })

  function makeService(
    storage: PrivateStorage,
    options: {
      prefix: string
      clock?: () => Date
      repo?: Parameters<typeof createAttachmentsService>[0]["repo"]
    },
  ) {
    return createAttachmentsService({
      database: testDb.database,
      storage,
      clock: options.clock ?? (() => T1),
      newId: makeIdGenerator(options.prefix),
      repo: options.repo,
    })
  }

  const actorA = { clinicId: CLINIC_A, userId: USER_A }

  async function countRows(patientId: string): Promise<number> {
    const result = await testDb.admin.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM attachments WHERE patient_id = $1",
      [patientId],
    )
    return Number(result.rows[0]?.n ?? 0)
  }

  it("accepts a PDF of exactly 5 bytes and returns only the public DTO", async () => {
    const storage = createFakePrivateStorage()
    const svc = makeService(storage, { prefix: "0000a001" })
    const created = await svc.upload(
      actorA,
      PATIENT_A1,
      { kind: "other", mime: "application/pdf" },
      pdfOfSize(5),
    )

    expect(created).toEqual({
      id: expect.stringMatching(UUID_V7),
      kind: "other",
      mime: "application/pdf",
      size: 5,
      createdAt: T1.toISOString(),
    })
    expect(attachmentSchema.parse(created)).toEqual(created)
    expect(Object.keys(created).sort()).toEqual(
      ["createdAt", "id", "kind", "mime", "size"].sort(),
    )
  })

  it("rejects bytes that cannot satisfy the declared signature or size", async () => {
    const storage = createFakePrivateStorage()
    const svc = makeService(storage, { prefix: "0000a002" })
    const pdf = { kind: "other", mime: "application/pdf" } as const

    await expect(
      svc.upload(actorA, PATIENT_A1, pdf, bytesOf(0x25)),
    ).rejects.toMatchObject(expectAppError("VALIDATION_ERROR", 400))
    await expect(
      svc.upload(actorA, PATIENT_A1, pdf, new Uint8Array(0)),
    ).rejects.toMatchObject(expectAppError("VALIDATION_ERROR", 400))
    await expect(
      svc.upload(actorA, PATIENT_A1, pdf, pdfOfSize(MAX_BYTES + 1)),
    ).rejects.toMatchObject(expectAppError("VALIDATION_ERROR", 400))
    await expect(
      svc.upload(
        actorA,
        PATIENT_A1,
        { kind: "image", mime: "image/png" },
        JPEG_BYTES,
      ),
    ).rejects.toMatchObject(expectAppError("VALIDATION_ERROR", 400))
    await expect(
      svc.upload(
        actorA,
        PATIENT_A1,
        { kind: "image", mime: "image/svg+xml" },
        bytesOf(0x3c, 0x73, 0x76, 0x67),
      ),
    ).rejects.toMatchObject(expectAppError("VALIDATION_ERROR", 400))
    expect(storage.usedBytes()).toBe(0)
  })

  it("accepts a PNG and JPEG with their real signatures", async () => {
    const storage = createFakePrivateStorage()
    const svc = makeService(storage, { prefix: "0000a003" })
    const png = await svc.upload(
      actorA,
      PATIENT_A1,
      { kind: "radiology", mime: "image/png" },
      PNG_BYTES,
    )
    const jpeg = await svc.upload(
      actorA,
      PATIENT_A1,
      { kind: "lab", mime: "image/jpeg" },
      JPEG_BYTES,
    )
    expect(png.mime).toBe("image/png")
    expect(jpeg.mime).toBe("image/jpeg")
  })

  it("rejects filenames, paths, client storage keys and the reserved consent kind", async () => {
    const storage = createFakePrivateStorage()
    const svc = makeService(storage, { prefix: "0000a004" })
    const pdf = pdfOfSize(8)

    await expect(
      svc.upload(
        actorA,
        PATIENT_A1,
        { kind: "other", mime: "application/pdf", filename: "scan.pdf" },
        pdf,
      ),
    ).rejects.toMatchObject(expectAppError("VALIDATION_ERROR", 400))
    await expect(
      svc.upload(
        actorA,
        PATIENT_A1,
        {
          kind: "other",
          mime: "application/pdf",
          storageKey: "018f0f0f-0000-7000-8000-000000000099",
        },
        pdf,
      ),
    ).rejects.toMatchObject(expectAppError("VALIDATION_ERROR", 400))
    await expect(
      svc.upload(
        actorA,
        PATIENT_A1,
        { kind: "consent", mime: "application/pdf" },
        pdf,
      ),
    ).rejects.toMatchObject(expectAppError("VALIDATION_ERROR", 400))
    expect(storage.usedBytes()).toBe(0)
  })

  it("accepts exactly the maximum size and stores a key distinct from the metadata id", async () => {
    const storage = createFakePrivateStorage()
    const svc = makeService(storage, { prefix: "0000a005" })
    const created = await svc.upload(
      actorA,
      PATIENT_A1,
      { kind: "other", mime: "application/pdf" },
      pdfOfSize(MAX_BYTES),
    )
    expect(created.size).toBe(MAX_BYTES)
    expect(storage.usedBytes()).toBe(MAX_BYTES)

    const audit = await testDb.admin.query<{
      diff_json: Record<string, unknown>
      entity_id: string
    }>(
      "SELECT diff_json, entity_id FROM audit_log WHERE entity = 'attachment' AND entity_id = $1",
      [created.id],
    )
    expect(audit.rows).toHaveLength(1)
    expect(audit.rows[0]?.diff_json).toEqual({
      kind: "other",
      mime: "application/pdf",
      size: MAX_BYTES,
    })

    const stored = await testDb.admin.query<{ storage_key: string }>(
      "SELECT storage_key FROM attachments WHERE id = $1",
      [created.id],
    )
    const key = stored.rows[0]?.storage_key ?? ""
    expect(key).toMatch(UUID_V7)
    expect(key).not.toBe(created.id)
  })

  it("rolls back the metadata and frees the staged object when the audit write fails", async () => {
    const storage = createFakePrivateStorage()
    // Real metadata insert, forced failure on the audit write.
    const svc = makeService(storage, {
      prefix: "0000a006",
      repo: {
        findActivePatientId,
        lockActivePatientId,
        insertAttachment,
        insertAttachmentAudit: async () => {
          throw new Error("forced audit failure")
        },
        findAttachment,
        countAttachments,
        listAttachments,
      },
    })

    const before = await countRows(PATIENT_A2)
    await expect(
      svc.upload(
        actorA,
        PATIENT_A2,
        { kind: "other", mime: "application/pdf" },
        pdfOfSize(64),
      ),
    ).rejects.toThrow("forced audit failure")

    expect(await countRows(PATIENT_A2)).toBe(before)
    expect(storage.usedBytes()).toBe(0)
  })

  it("does not attach a file to a patient deleted after the first check", async () => {
    const inner = createFakePrivateStorage()
    // The soft delete lands between staging and the metadata transaction.
    const deletingStorage: PrivateStorage = {
      put: async (key, bytes) => {
        await inner.put(key, bytes)
        await testDb.admin.query(
          "UPDATE patients SET deleted_at = now() WHERE id = $1",
          [PATIENT_GONE],
        )
      },
      get: (key) => inner.get(key),
      remove: (key) => inner.remove(key),
    }
    const svc = makeService(deletingStorage, { prefix: "0000a0e1" })

    const before = await countRows(PATIENT_GONE)
    await expect(
      svc.upload(
        actorA,
        PATIENT_GONE,
        { kind: "other", mime: "application/pdf" },
        pdfOfSize(64),
      ),
    ).rejects.toMatchObject(expectAppError("NOT_FOUND", 404))

    expect(await countRows(PATIENT_GONE)).toBe(before)
    expect(inner.usedBytes()).toBe(0)
  })

  it("keeps a failed removal, retries it before the next write, and logs only a count", async () => {
    const inner = createFakePrivateStorage()
    let failingRemovals = 1
    const flaky: PrivateStorage = {
      put: (key, bytes) => inner.put(key, bytes),
      get: (key) => inner.get(key),
      remove: async (key) => {
        if (failingRemovals > 0) {
          failingRemovals -= 1
          throw new Error("disk busy")
        }
        await inner.remove(key)
      },
    }
    const pending = createPendingRemovals()
    const events: StorageCleanupEvent[] = []
    const logger = (event: StorageCleanupEvent) => {
      events.push(event)
    }
    const failingInsert: AttachmentsRepo = {
      findActivePatientId,
      lockActivePatientId,
      insertAttachment: async () => {
        throw new Error("insert failed")
      },
      insertAttachmentAudit,
      findAttachment,
      countAttachments,
      listAttachments,
    }
    const failing = createAttachmentsService({
      database: testDb.database,
      storage: flaky,
      clock: () => T1,
      newId: makeIdGenerator("0000a0e2"),
      repo: failingInsert,
      pendingRemovals: pending,
      logger,
    })

    await expect(
      failing.upload(
        actorA,
        PATIENT_A2,
        { kind: "other", mime: "application/pdf" },
        pdfOfSize(64),
      ),
    ).rejects.toThrow("insert failed")
    expect(pending.keys.size).toBe(1)
    expect(inner.usedBytes()).toBe(64)
    // Only the event name and the count are logged: no keys, names or patients.
    expect(events).toEqual([{ event: "attachment_cleanup_failed", pending: 1 }])

    const working = createAttachmentsService({
      database: testDb.database,
      storage: flaky,
      clock: () => T2,
      newId: makeIdGenerator("0000a0e3"),
      pendingRemovals: pending,
      logger,
    })
    await working.upload(
      actorA,
      PATIENT_A2,
      { kind: "other", mime: "application/pdf" },
      pdfOfSize(64),
    )
    expect(pending.keys.size).toBe(0)
    expect(events).toHaveLength(1)
    // The retried removal freed the orphan; only the new object remains.
    expect(inner.usedBytes()).toBe(64)
  })

  it("does not write a patient from another clinic and checks membership first", async () => {
    const storage = createFakePrivateStorage()
    const svc = makeService(storage, { prefix: "0000a007" })
    const pdf = { kind: "other", mime: "application/pdf" } as const

    await expect(
      svc.upload(actorA, PATIENT_B1, pdf, pdfOfSize(8)),
    ).rejects.toMatchObject(expectAppError("NOT_FOUND", 404))

    await expect(
      svc.upload(
        { clinicId: CLINIC_A, userId: USER_B },
        PATIENT_A1,
        pdf,
        pdfOfSize(8),
      ),
    ).rejects.toMatchObject(expectAppError("FORBIDDEN", 403))

    await expect(
      svc.upload(
        { clinicId: CLINIC_A, userId: USER_C },
        PATIENT_A1,
        pdf,
        pdfOfSize(8),
      ),
    ).rejects.toMatchObject(expectAppError("FORBIDDEN", 403))

    expect(storage.usedBytes()).toBe(0)
  })

  it("keeps patients apart: lists exclude other patients and wrong tuples return 404", async () => {
    const storage = createFakePrivateStorage()
    let now = T1
    const svc = makeService(storage, {
      prefix: "0000a008",
      clock: () => now,
    })
    const pdf = { kind: "other", mime: "application/pdf" } as const

    const aOne = await svc.upload(actorA, PATIENT_ISO_1, pdf, pdfOfSize(8))
    now = T2
    const aTwo = await svc.upload(actorA, PATIENT_ISO_2, pdf, pdfOfSize(8))

    const listA1 = await svc.list(actorA, PATIENT_ISO_1)
    expect(listA1.data.map((row) => row.id)).toEqual([aOne.id])
    expect(listA1.total).toBe(1)
    expect(listA1.page).toBe(1)
    expect(listA1.pageSize).toBe(20)

    await expect(svc.get(actorA, PATIENT_ISO_2, aOne.id)).rejects.toMatchObject(
      expectAppError("NOT_FOUND", 404),
    )
    await expect(svc.get(actorA, PATIENT_ISO_1, aTwo.id)).rejects.toMatchObject(
      expectAppError("NOT_FOUND", 404),
    )
    await expect(svc.get(actorA, PATIENT_ISO_1, aOne.id)).resolves.toEqual(aOne)

    await expect(
      svc.download(actorA, PATIENT_ISO_2, aOne.id),
    ).rejects.toMatchObject(expectAppError("NOT_FOUND", 404))
    await expect(
      svc.download(actorA, PATIENT_ISO_1, aTwo.id),
    ).rejects.toMatchObject(expectAppError("NOT_FOUND", 404))
    const own = await svc.download(actorA, PATIENT_ISO_1, aOne.id)
    expect(own.bytes).toEqual(pdfOfSize(8))
  })

  it("orders lists by creation time descending and paginates", async () => {
    const storage = createFakePrivateStorage()
    let now = T1
    const svc = makeService(storage, { prefix: "0000a009", clock: () => now })
    const pdf = { kind: "other", mime: "application/pdf" } as const

    const first = await svc.upload(actorA, PATIENT_ORDER, pdf, pdfOfSize(8))
    now = T2
    const second = await svc.upload(actorA, PATIENT_ORDER, pdf, pdfOfSize(8))

    const page = await svc.list(actorA, PATIENT_ORDER, { page: 1, pageSize: 1 })
    expect(page.total).toBe(2)
    expect(page.data.map((row) => row.id)).toEqual([second.id])

    const next = await svc.list(actorA, PATIENT_ORDER, { page: 2, pageSize: 1 })
    expect(next.data.map((row) => row.id)).toEqual([first.id])
    await expect(
      svc.list(actorA, PATIENT_ORDER, { page: 1, pageSize: 1, extra: true }),
    ).rejects.toMatchObject(expectAppError("VALIDATION_ERROR", 400))
  })

  it("returns 404 on download after the volatile fake loses its bytes", async () => {
    const firstStorage = createFakePrivateStorage()
    const writer = makeService(firstStorage, { prefix: "0000a00a" })
    const created = await writer.upload(
      actorA,
      PATIENT_A1,
      { kind: "image", mime: "image/jpeg" },
      JPEG_BYTES,
    )

    // A restarted process gets a new, empty fake; metadata remains.
    const restartedStorage = createFakePrivateStorage()
    const reader = makeService(restartedStorage, { prefix: "0000a00b" })
    await expect(
      reader.download(actorA, PATIENT_A1, created.id),
    ).rejects.toMatchObject(expectAppError("NOT_FOUND", 404))
    await expect(reader.get(actorA, PATIENT_A1, created.id)).resolves.toEqual(
      created,
    )
  })
})
