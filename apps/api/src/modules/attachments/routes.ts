import type { Database } from "@clinic-os/db/db"
import { type Id, idSchema, pageQuerySchema } from "@clinic-os/shared/base"
import {
  ATTACHMENT_MIMES,
  type Attachment,
  type AttachmentMime,
  attachmentListSchema,
  attachmentSchema,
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
import { recordMedicalAccess } from "../medical-access/service.ts"
import {
  countAttachments,
  findActivePatientId,
  findAttachment,
  listAttachments,
} from "./repo.ts"
import {
  type AttachmentActor,
  type AttachmentsRepo,
  createAttachmentsService,
} from "./service.ts"
import type { PrivateStorage } from "./storage.ts"

export interface AttachmentRouteDeps {
  readonly database: Database
  readonly config: AuthConfig
  readonly clock?: () => Date
  readonly newId?: () => Id
  readonly repo?: AttachmentsRepo | undefined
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

// One short protected transaction: session, active membership, permission.
// Returns the callback's value; the commit happens before the caller reads storage.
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

  // Built per request: the write recheck carries that request's own patient.
  function serviceFor(request: {
    clinicId: string
    userId: Id
    patientId: Id
  }) {
    return createAttachmentsService({
      database: deps.database,
      storage: {
        get: (key) => objects.get(key),
        remove: (key) => objects.remove(key),
        put: async (key, bytes) => {
          // Recheck permission and the active patient in a short transaction
          // before the object write, which itself stays outside any transaction.
          await authorized(
            deps,
            request.clinicId,
            request.userId,
            "medical:write",
            async (scope) => {
              if (!(await findActivePatientId(scope, request.patientId))) {
                throw new AppError("NOT_FOUND")
              }
            },
          )
          await objects.put(key, bytes)
        },
      },
      clock,
      newId,
      repo: deps.repo,
    })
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
    const page = await authorized(
      deps,
      clinicId,
      userId,
      "medical:read",
      async (scope) => {
        // The access row is written in the same transaction as the read, so a
        // failed record aborts the response.
        await recordMedicalAccess(
          scope,
          patientId,
          "attachment_list",
          clock,
          newId,
        )
        const total = await countAttachments(scope, patientId)
        const rows = await listAttachments(scope, patientId, query)
        return { total, rows }
      },
    )
    return context.json(
      attachmentListSchema.parse({
        data: page.rows.map((row) =>
          attachmentSchema.parse({
            id: row.id,
            kind: row.kind,
            mime: row.mime,
            size: row.size,
            createdAt: row.createdAt,
          }),
        ),
        page: query.page,
        pageSize: query.pageSize,
        total: page.total,
      }),
    )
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

    // Commit the access attempt before the storage read: a missing object
    // then answers 404 but keeps the row.
    const record = await authorized(
      deps,
      clinicId,
      userId,
      "medical:read",
      async (scope) => {
        const found = await findAttachment(scope, patientId, attachmentId)
        if (found === undefined) throw new AppError("NOT_FOUND")
        await recordMedicalAccess(
          scope,
          patientId,
          "attachment_download",
          clock,
          newId,
        )
        return found
      },
    )

    const stored = await objects.get(record.storageKey)
    if (stored === undefined) throw new AppError("NOT_FOUND")
    const bytes = new Uint8Array(stored)

    const mime = mimeFromContentType(record.mime)
    return context.body(bytes, 200, {
      "Content-Type": mime,
      "Content-Length": String(bytes.byteLength),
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

    // Permission and the active patient are checked before any byte is read.
    await authorized(deps, clinicId, userId, "medical:write", async (scope) => {
      if (!(await findActivePatientId(scope, patientId))) {
        throw new AppError("NOT_FOUND")
      }
    })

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
    const service = serviceFor({ clinicId, userId, patientId })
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
