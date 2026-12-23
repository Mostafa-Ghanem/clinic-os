import type { Database } from "@clinic-os/db/db"
import { type Id, idSchema } from "@clinic-os/shared/base"
import {
  type Attachment,
  type AttachmentList,
  type AttachmentMime,
  type AttachmentUploadKind,
  attachmentMimeSchema,
  attachmentSchema,
  attachmentUploadKindSchema,
  MAX_ATTACHMENT_SIZE_BYTES,
} from "@clinic-os/shared/patient-records"
import { z } from "zod"
import { AppError, parseInput } from "../../lib/http.ts"
import { type TenantContext, withTenant } from "../../lib/tenancy.ts"
import {
  type AttachmentRecord,
  countAttachments,
  findActivePatientId,
  findAttachment,
  insertAttachment,
  insertAttachmentAudit,
  listAttachments,
  lockActivePatientId,
} from "./repo.ts"
import type { PrivateStorage } from "./storage.ts"

export interface AttachmentActor {
  readonly clinicId: Id
  readonly userId: Id
}

export interface AttachmentsRepo {
  readonly findActivePatientId: typeof findActivePatientId
  readonly lockActivePatientId: typeof lockActivePatientId
  readonly insertAttachment: typeof insertAttachment
  readonly insertAttachmentAudit: typeof insertAttachmentAudit
  readonly findAttachment: typeof findAttachment
  readonly countAttachments: typeof countAttachments
  readonly listAttachments: typeof listAttachments
}

export interface AttachmentsServiceDeps {
  readonly database: Database
  readonly storage: PrivateStorage
  readonly clock: () => Date
  readonly newId: () => Id
  readonly repo?: AttachmentsRepo | undefined
  // Shared across services so a failed removal is retried by a later write.
  readonly pendingRemovals?: PendingRemovals | undefined
  readonly logger?: ((event: StorageCleanupEvent) => void) | undefined
}

// Storage keys of objects whose removal failed. Keys are server-made UUIDv7
// values, and the log event carries only a count.
export interface PendingRemovals {
  readonly keys: Set<string>
}

export interface StorageCleanupEvent {
  readonly event: "attachment_cleanup_failed"
  readonly pending: number
}

export function createPendingRemovals(): PendingRemovals {
  return { keys: new Set<string>() }
}

export interface AttachmentDownload {
  readonly attachment: Attachment
  readonly bytes: Uint8Array
}

export interface AttachmentsService {
  upload(
    actor: AttachmentActor,
    patientId: Id,
    input: unknown,
    bytes: Uint8Array,
  ): Promise<Attachment>
  list(
    actor: AttachmentActor,
    patientId: Id,
    query?: unknown,
  ): Promise<AttachmentList>
  get(actor: AttachmentActor, patientId: Id, id: Id): Promise<Attachment>
  download(
    actor: AttachmentActor,
    patientId: Id,
    id: Id,
  ): Promise<AttachmentDownload>
}

// Strict: filenames, paths and client storage keys are unknown keys.
export const attachmentUploadSchema = z.strictObject({
  kind: attachmentUploadKindSchema,
  mime: attachmentMimeSchema,
})

// Numeric, already-parsed pagination. Defaults are 20 per page, page 1.
export const attachmentPaginationSchema = z.strictObject({
  page: z.int().min(1).max(1_000_000).default(1),
  pageSize: z.int().min(1).max(100).default(20),
})

const PDF_SIGNATURE = Uint8Array.of(0x25, 0x50, 0x44, 0x46, 0x2d) // %PDF-
const PNG_SIGNATURE = Uint8Array.of(
  0x89,
  0x50,
  0x4e,
  0x47,
  0x0d,
  0x0a,
  0x1a,
  0x0a,
)
const JPEG_SIGNATURE = Uint8Array.of(0xff, 0xd8, 0xff)

const SIGNATURE_BY_MIME: Record<AttachmentMime, Uint8Array> = {
  "application/pdf": PDF_SIGNATURE,
  "image/png": PNG_SIGNATURE,
  "image/jpeg": JPEG_SIGNATURE,
}

function hasSignature(bytes: Uint8Array, signature: Uint8Array): boolean {
  if (bytes.byteLength < signature.byteLength) return false
  return signature.every((value, index) => bytes[index] === value)
}

// Format check only: the declared type must match the real leading bytes.
export function assertStoredFile(mime: AttachmentMime, bytes: Uint8Array) {
  if (bytes.byteLength < 1 || bytes.byteLength > MAX_ATTACHMENT_SIZE_BYTES) {
    throw new AppError("VALIDATION_ERROR", [
      { path: "body.file", code: "invalid_size" },
    ])
  }
  if (!hasSignature(bytes, SIGNATURE_BY_MIME[mime])) {
    throw new AppError("VALIDATION_ERROR", [
      { path: "body.file", code: "invalid_signature" },
    ])
  }
}

// Only the public fields leave the service; the storage key never does.
function toAttachment(record: {
  readonly id: Id
  readonly kind: AttachmentRecord["kind"]
  readonly mime: string
  readonly size: number
  readonly createdAt: string
}): Attachment {
  return attachmentSchema.parse({
    id: record.id,
    kind: record.kind,
    mime: record.mime,
    size: record.size,
    createdAt: record.createdAt,
  })
}

export function createAttachmentsService(
  deps: AttachmentsServiceDeps,
): AttachmentsService {
  const repo: AttachmentsRepo = deps.repo ?? {
    findActivePatientId,
    lockActivePatientId,
    insertAttachment,
    insertAttachmentAudit,
    findAttachment,
    countAttachments,
    listAttachments,
  }
  const pending = deps.pendingRemovals ?? createPendingRemovals()

  function scoped<Result>(
    actor: AttachmentActor,
    run: (scope: TenantContext) => Promise<Result>,
  ): Promise<Result> {
    return withTenant(deps.database, actor.clinicId, actor.userId, run)
  }

  function reportCleanupFailure(): void {
    deps.logger?.({
      event: "attachment_cleanup_failed",
      pending: pending.keys.size,
    })
  }

  // A failed removal is kept and retried before the next write; it never throws.
  async function discard(key: string): Promise<void> {
    try {
      await deps.storage.remove(key)
    } catch {
      pending.keys.add(key)
      reportCleanupFailure()
    }
  }

  async function retryPendingRemovals(): Promise<void> {
    for (const key of [...pending.keys]) {
      try {
        await deps.storage.remove(key)
        pending.keys.delete(key)
      } catch {
        reportCleanupFailure()
      }
    }
  }

  return {
    async upload(actor, rawPatientId, rawInput, bytes) {
      const patientId = parseInput(idSchema, rawPatientId, "patientId")
      const input = parseInput(attachmentUploadSchema, rawInput, "body")
      assertStoredFile(input.mime, bytes)

      // Membership and the active patient are checked before any byte is staged.
      const patientFound = await scoped(actor, (scope) =>
        repo.findActivePatientId(scope, patientId),
      )
      if (!patientFound) {
        throw new AppError("NOT_FOUND")
      }

      const id = deps.newId()
      const storageKey = deps.newId()
      const auditId = deps.newId()
      const createdAt = deps.clock().toISOString()
      const kind: AttachmentUploadKind = input.kind
      const size = bytes.byteLength

      await retryPendingRemovals()

      // Object write stays outside the database transaction.
      await deps.storage.put(storageKey, bytes)

      try {
        return await scoped(actor, async (scope) => {
          // Locked in the same transaction as the insert, so a concurrent
          // soft delete cannot leave a live attachment on a deleted patient.
          if (!(await repo.lockActivePatientId(scope, patientId))) {
            throw new AppError("NOT_FOUND")
          }
          await repo.insertAttachment(scope, {
            id,
            patientId,
            kind,
            mime: input.mime,
            size,
            storageKey,
            createdAt,
          })
          await repo.insertAttachmentAudit(scope, {
            id: auditId,
            entityId: id,
            action: "create",
            diffJson: { kind, mime: input.mime, size },
            createdAt,
          })
          return toAttachment({
            id,
            kind,
            mime: input.mime,
            size,
            createdAt,
          })
        })
      } catch (error: unknown) {
        // The original failure is the one the caller sees.
        await discard(storageKey)
        throw error
      }
    },

    async list(actor, rawPatientId, rawQuery = {}) {
      const patientId = parseInput(idSchema, rawPatientId, "patientId")
      const query = parseInput(attachmentPaginationSchema, rawQuery, "query")
      return scoped(actor, async (scope) => {
        const total = await repo.countAttachments(scope, patientId)
        const rows = await repo.listAttachments(scope, patientId, query)
        return {
          data: rows.map(toAttachment),
          page: query.page,
          pageSize: query.pageSize,
          total,
        }
      })
    },

    async get(actor, rawPatientId, rawId) {
      const patientId = parseInput(idSchema, rawPatientId, "patientId")
      const id = parseInput(idSchema, rawId, "id")
      const record = await scoped(actor, (scope) =>
        repo.findAttachment(scope, patientId, id),
      )
      if (record === undefined) {
        throw new AppError("NOT_FOUND")
      }
      return toAttachment(record)
    },

    async download(actor, rawPatientId, rawId) {
      const patientId = parseInput(idSchema, rawPatientId, "patientId")
      const id = parseInput(idSchema, rawId, "id")
      const record = await scoped(actor, (scope) =>
        repo.findAttachment(scope, patientId, id),
      )
      if (record === undefined) {
        throw new AppError("NOT_FOUND")
      }
      // A volatile fake can lose bytes while metadata survives.
      const bytes = await deps.storage.get(record.storageKey)
      if (bytes === undefined) {
        throw new AppError("NOT_FOUND")
      }
      return { attachment: toAttachment(record), bytes }
    },
  }
}
