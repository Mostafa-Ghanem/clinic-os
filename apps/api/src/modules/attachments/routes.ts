import type { Database } from "@clinic-os/db/db"
import { type Id, idSchema, pageQuerySchema } from "@clinic-os/shared/base"
import {
  ATTACHMENT_MIMES,
  type Attachment,
  type AttachmentMime,
  attachmentUploadKindSchema,
  MAX_ATTACHMENT_SIZE_BYTES,
} from "@clinic-os/shared/patient-records"
import { hasPermission, type Permission } from "@clinic-os/shared/permissions"
import type { Hono } from "hono"
import { v7 as uuidv7 } from "uuid"
import { z } from "zod"
import { AppError, type HttpEnv, parseInput } from "../../lib/http.ts"
import { type TenantContext, withTenant } from "../../lib/tenancy.ts"
import { type AuthConfig, readSession } from "../auth/instance.ts"
import {
  getMedicalAccessHistory,
  recordMedicalAccess,
} from "../medical-access/service.ts"
import {
  type AttachmentActor,
  type AttachmentsRepo,
  type AttachmentsService,
  createAttachmentsService,
  createPendingRemovals,
  type StorageCleanupEvent,
} from "./service.ts"
import type { PrivateStorage } from "./storage.ts"

export interface AttachmentRouteDeps {
  readonly database: Database
  readonly config: AuthConfig
  readonly clock?: () => Date
  readonly newId?: () => Id
  readonly repo?: AttachmentsRepo | undefined
  readonly logger?: ((event: StorageCleanupEvent) => void) | undefined
}

const PATIENT_BASE = "/v1/clinics/:clinicId/patients/:patientId/attachments"

const uploadQuerySchema = z.strictObject({
  kind: attachmentUploadKindSchema,
})

// Neutral, fixed names: nothing from the client reaches Content-Disposition.
const FILE_EXTENSION: Record<AttachmentMime, string> = {
  "application/pdf": "pdf",
  "image/png": "png",
  "image/jpeg": "jpg",
}

function requireOrigin(
  headerOrigin: string | undefined,
  trustedOrigin: string,
): void {
  if (headerOrigin !== trustedOrigin) {
    throw new AppError("FORBIDDEN")
  }
}

function parseQuery(url: string): Record<string, string> {
  const query: Record<string, string> = {}
  for (const [key, value] of new URL(url).searchParams) {
    if (Object.hasOwn(query, key)) {
      throw new AppError("VALIDATION_ERROR", [
        { path: `query.${key}`, code: "duplicate" },
      ])
    }
    query[key] = value
  }
  return query
}

async function sessionUserId(
  deps: AttachmentRouteDeps,
  headers: Headers,
): Promise<Id> {
  const session = await deps.database.transaction(async (tx) => {
    await tx.setRole("clinic_auth")
    return readSession(tx, deps.config, headers)
  })
  if (session === null) throw new AppError("UNAUTHENTICATED")
  return parseInput(idSchema, session.userId, "session.userId")
}

// One short protected transaction: active membership, then permission.
// The caller's commit happens before any storage read or write.
function authorized<Result>(
  deps: AttachmentRouteDeps,
  clinicId: string,
  userId: Id,
  permission: Permission,
  run: (scope: TenantContext) => Promise<Result>,
): Promise<Result> {
  return withTenant(deps.database, clinicId, userId, async (scope) => {
    if (!hasPermission(scope.role, permission)) {
      throw new AppError("FORBIDDEN")
    }
    return run(scope)
  })
}

// Reads at most max bytes; stops at max+1 and cancels the stream.
async function readBounded(
  request: Request,
  max: number,
): Promise<Uint8Array | undefined> {
  const reader = request.body?.getReader()
  if (reader === undefined) return new Uint8Array(0)
  const chunks: Uint8Array[] = []
  let total = 0
  let done = false
  while (!done) {
    const next = await reader.read()
    if (next.done) {
      done = true
    } else {
      total += next.value.byteLength
      if (total > max) {
        await reader.cancel()
        return undefined
      }
      chunks.push(next.value)
    }
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return bytes
}

// The patient must be live before any byte is read. getMedicalAccessHistory
// performs that check and writes nothing; it throws NOT_FOUND otherwise.
async function assertLivePatient(scope: TenantContext, patientId: Id) {
  await getMedicalAccessHistory(scope, patientId, 1, 1)
}

function mimeFromContentType(value: string | undefined): AttachmentMime {
  const match = ATTACHMENT_MIMES.find((mime) => mime === value)
  if (match === undefined) {
    throw new AppError("VALIDATION_ERROR", [
      { path: "headers.content-type", code: "unsupported_type" },
    ])
  }
  return match
}

// Registers the attachment routes. Without a storage instance the routes stay
// unregistered, so requests get 404 and nothing is reachable.
export function registerAttachmentRoutes(
  app: Hono<HttpEnv>,
  deps: AttachmentRouteDeps,
  storage?: PrivateStorage,
): void {
  if (storage === undefined) return
  const objects: PrivateStorage = storage

  const clock = deps.clock ?? (() => new Date())
  const newId = deps.newId ?? (() => uuidv7())

  // Each request gets its own service. The storage port carries the request's
  // checks: uploads recheck medical:write before the object write, and downloads
  // record attachment_download in a committed transaction before the bytes are read.
  // One pending-removal list for the registration, shared by every request's service.
  const pendingRemovals = createPendingRemovals()

  function serviceFor(port: PrivateStorage): AttachmentsService {
    return createAttachmentsService({
      database: deps.database,
      storage: port,
      clock,
      newId,
      repo: deps.repo,
      pendingRemovals,
      logger: deps.logger,
    })
  }

  function uploadStorage(request: {
    clinicId: string
    userId: Id
    patientId: Id
  }): PrivateStorage {
    return {
      get: (key) => objects.get(key),
      remove: (key) => objects.remove(key),
      put: async (key, bytes) => {
        // Recheck session, membership, permission and the live patient before the write.
        await authorized(
          deps,
          request.clinicId,
          request.userId,
          "medical:write",
          (scope) => assertLivePatient(scope, request.patientId),
        )
        await objects.put(key, bytes)
      },
    }
  }

  function downloadStorage(request: {
    clinicId: string
    userId: Id
    patientId: Id
  }): PrivateStorage {
    return {
      get: async (key) => {
        // Committed before the read: a missing object still keeps this row.
        await authorized(
          deps,
          request.clinicId,
          request.userId,
          "medical:read",
          (scope) =>
            recordMedicalAccess(
              scope,
              request.patientId,
              "attachment_download",
              clock,
              newId,
            ),
        )
        return objects.get(key)
      },
      remove: () => Promise.reject(new Error("download storage is read-only")),
      put: () => Promise.reject(new Error("download storage is read-only")),
    }
  }

  app.get(`${PATIENT_BASE}`, async (context) => {
    const clinicId = context.req.param("clinicId") ?? ""
    const patientId = parseInput(
      idSchema,
      context.req.param("patientId"),
      "path.patientId",
    )
    const userId = await sessionUserId(deps, context.req.raw.headers)
    const query = parseInput(
      pageQuerySchema,
      parseQuery(context.req.url),
      "query",
    )
    // Committed access row first; the list read then runs in its own transaction.
    await authorized(deps, clinicId, userId, "medical:read", (scope) =>
      recordMedicalAccess(scope, patientId, "attachment_list", clock, newId),
    )
    const service = serviceFor(objects)
    const list = await service.list({ clinicId, userId }, patientId, query)
    return context.json(list)
  })

  app.get(`${PATIENT_BASE}/:attachmentId/content`, async (context) => {
    const clinicId = context.req.param("clinicId") ?? ""
    const patientId = parseInput(
      idSchema,
      context.req.param("patientId"),
      "path.patientId",
    )
    const attachmentId = parseInput(
      idSchema,
      context.req.param("attachmentId"),
      "path.attachmentId",
    )
    const userId = await sessionUserId(deps, context.req.raw.headers)
    await authorized(
      deps,
      clinicId,
      userId,
      "medical:read",
      async () => undefined,
    )

    const service = serviceFor(downloadStorage({ clinicId, userId, patientId }))
    const { attachment, bytes } = await service.download(
      { clinicId, userId },
      patientId,
      attachmentId,
    )

    const mime: AttachmentMime = mimeFromContentType(attachment.mime)
    const body = new Uint8Array(bytes)
    return context.body(body, 200, {
      "Content-Type": mime,
      "Content-Length": String(body.byteLength),
      "Content-Disposition": `attachment; filename="attachment.${FILE_EXTENSION[mime]}"`,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-store",
    })
  })

  app.post(`${PATIENT_BASE}`, async (context) => {
    const clinicId = context.req.param("clinicId") ?? ""
    const patientId = parseInput(
      idSchema,
      context.req.param("patientId"),
      "path.patientId",
    )
    requireOrigin(context.req.header("origin"), deps.config.trustedOrigin)
    const userId = await sessionUserId(deps, context.req.raw.headers)

    // Membership, permission and the live patient are checked before any byte is read.
    await authorized(deps, clinicId, userId, "medical:write", (scope) =>
      assertLivePatient(scope, patientId),
    )

    const query = parseInput(
      uploadQuerySchema,
      parseQuery(context.req.url),
      "query",
    )
    const mime = mimeFromContentType(context.req.header("content-type"))

    const declared = context.req.header("content-length")
    if (declared !== undefined) {
      if (!/^[0-9]+$/.test(declared)) {
        throw new AppError("VALIDATION_ERROR", [
          { path: "headers.content-length", code: "invalid" },
        ])
      }
      if (Number(declared) > MAX_ATTACHMENT_SIZE_BYTES) {
        throw new AppError("VALIDATION_ERROR", [
          { path: "headers.content-length", code: "too_large" },
        ])
      }
    }

    const bytes = await readBounded(context.req.raw, MAX_ATTACHMENT_SIZE_BYTES)
    if (bytes === undefined) {
      throw new AppError("VALIDATION_ERROR", [
        { path: "body", code: "too_large" },
      ])
    }

    const actor: AttachmentActor = { clinicId, userId }
    const service = serviceFor(uploadStorage({ clinicId, userId, patientId }))
    const created: Attachment = await service.upload(
      actor,
      patientId,
      { kind: query.kind, mime },
      bytes,
    )
    return context.json({ data: created }, 201, {
      Location: `/v1/clinics/${clinicId}/patients/${patientId}/attachments/${created.id}/content`,
    })
  })
}
