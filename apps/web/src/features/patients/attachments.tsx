import type { Locale, TranslationKey } from "@clinic-os/i18n"
import { direction, featureTranslator, translate } from "@clinic-os/i18n"
import {
  ATTACHMENT_MIMES,
  ATTACHMENT_UPLOAD_KINDS,
  type Attachment,
  type AttachmentList,
  type AttachmentMime,
  type AttachmentUploadKind,
  attachmentListSchema,
  attachmentSchema,
  MAX_ATTACHMENT_SIZE_BYTES,
} from "@clinic-os/shared/patient-records"
import { hasPermission } from "@clinic-os/shared/permissions"
import { Button, Select } from "@clinic-os/ui/controls"
import { Loading } from "@clinic-os/ui/states"
import {
  type QueryClient,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query"
import type { FormEvent } from "react"
import { useRef, useState } from "react"
import type { StaffMembership } from "../../clinic-session.tsx"
import {
  ApiError,
  apiRequest,
  formatCairoDateTime,
  type ResponseSchema,
} from "../../lib/client.ts"
import arMessages from "./attachments/ar.json" with { type: "json" }
import enMessages from "./attachments/en.json" with { type: "json" }

const attachmentsT = featureTranslator(arMessages, enMessages)
export const ATTACHMENTS_PAGE_SIZE = 20

function dataEnvelope<T>(schema: ResponseSchema<T>): ResponseSchema<T> {
  return {
    parse(input: unknown): T {
      if (
        typeof input !== "object" ||
        input === null ||
        Object.keys(input).length !== 1 ||
        !("data" in input)
      ) {
        throw new TypeError("Invalid attachment envelope")
      }
      return schema.parse(input.data)
    },
  }
}

const attachmentEnvelope = dataEnvelope<Attachment>(attachmentSchema)

// Western digits in both languages, as everywhere else.
export function formatFileSize(bytes: number, locale: Locale): string {
  const [value, unit] =
    bytes >= 1_048_576
      ? [bytes / 1_048_576, "megabyte"]
      : bytes >= 1024
        ? [bytes / 1024, "kilobyte"]
        : [bytes, "byte"]
  return new Intl.NumberFormat(locale === "ar" ? "ar-EG-u-nu-latn" : "en", {
    style: "unit",
    unit,
    maximumFractionDigits: 1,
  }).format(value)
}

export function attachmentsListKey(
  clinicId: string,
  patientId: string,
  page: number,
) {
  return ["attachments", clinicId, patientId, page] as const
}

export function invalidatePatientAttachments(
  client: QueryClient,
  clinicId: string,
  patientId: string,
): Promise<void> {
  return client.invalidateQueries({
    queryKey: ["attachments", clinicId, patientId],
  })
}

export function canReadAttachments(
  membership: StaffMembership | null,
  clinicId: string,
): boolean {
  return (
    membership !== null &&
    membership.clinicId === clinicId &&
    hasPermission(membership.role, "medical:read")
  )
}

export function canWriteAttachments(
  membership: StaffMembership | null,
  clinicId: string,
): boolean {
  return (
    canReadAttachments(membership, clinicId) &&
    membership !== null &&
    hasPermission(membership.role, "medical:write")
  )
}

function attachmentsBasePath(clinicId: string, patientId: string): string {
  return `/v1/clinics/${encodeURIComponent(clinicId)}/patients/${encodeURIComponent(patientId)}/attachments`
}

export function attachmentContentPath(
  clinicId: string,
  patientId: string,
  attachmentId: string,
): string {
  return `${attachmentsBasePath(clinicId, patientId)}/${encodeURIComponent(attachmentId)}/content`
}

export function listAttachments(
  clinicId: string,
  patientId: string,
  page: number,
  signal?: AbortSignal,
): Promise<AttachmentList> {
  const params = new URLSearchParams({
    page: String(page),
    pageSize: String(ATTACHMENTS_PAGE_SIZE),
  })
  return apiRequest(
    `${attachmentsBasePath(clinicId, patientId)}?${params.toString()}`,
    attachmentListSchema,
    { signal },
  )
}

export function isValidAttachmentFile(file: File): boolean {
  return (
    file.size >= 1 &&
    file.size <= MAX_ATTACHMENT_SIZE_BYTES &&
    ATTACHMENT_MIMES.includes(file.type as AttachmentMime)
  )
}

export async function uploadAttachment(input: {
  readonly clinicId: string
  readonly patientId: string
  readonly kind: AttachmentUploadKind
  readonly file: File
}): Promise<Attachment> {
  if (!isValidAttachmentFile(input.file)) {
    throw new Error("Invalid attachment file")
  }
  const params = new URLSearchParams({ kind: input.kind })
  return apiRequest(
    `${attachmentsBasePath(input.clinicId, input.patientId)}?${params.toString()}`,
    attachmentEnvelope,
    {
      method: "POST",
      body: input.file,
    },
  )
}

export type AttachmentUploadResult =
  | { readonly ok: true; readonly attachment: Attachment }
  | { readonly ok: false; readonly reason: "invalid_file" | TranslationKey }

export async function submitAttachmentUpload(input: {
  readonly clinicId: string
  readonly patientId: string
  readonly kind: AttachmentUploadKind
  readonly file: File | null
  readonly queryClient: QueryClient
}): Promise<AttachmentUploadResult> {
  if (input.file === null || !isValidAttachmentFile(input.file)) {
    return { ok: false, reason: "invalid_file" }
  }
  try {
    const attachment = await uploadAttachment({
      clinicId: input.clinicId,
      patientId: input.patientId,
      kind: input.kind,
      file: input.file,
    })
    await invalidatePatientAttachments(
      input.queryClient,
      input.clinicId,
      input.patientId,
    )
    return { ok: true, attachment }
  } catch (error: unknown) {
    return {
      ok: false,
      reason: error instanceof ApiError ? error.messageKey : "errors.internal",
    }
  }
}

export type PatientAttachmentsProps = {
  readonly locale: Locale
  readonly clinicId: string
  readonly patientId: string
  readonly membership: StaffMembership | null
}

export function PatientAttachments({
  locale,
  clinicId,
  patientId,
  membership,
}: PatientAttachmentsProps) {
  const queryClient = useQueryClient()
  const canRead = canReadAttachments(membership, clinicId)
  const canWrite = canWriteAttachments(membership, clinicId)
  const [page, setPage] = useState(1)
  const [kind, setKind] = useState<AttachmentUploadKind>("image")
  const [selectedFile, setSelectedFile] = useState<File | null>(null)
  const [validationError, setValidationError] = useState(false)
  const fileInputRef = useRef<HTMLInputElement | null>(null)

  const [trackedScope, setTrackedScope] = useState(`${clinicId}:${patientId}`)
  const scope = `${clinicId}:${patientId}`
  if (trackedScope !== scope) {
    setTrackedScope(scope)
    setPage(1)
    setSelectedFile(null)
    setValidationError(false)
  }

  const listQuery = useQuery({
    queryKey: attachmentsListKey(clinicId, patientId, page),
    queryFn: ({ signal }) => listAttachments(clinicId, patientId, page, signal),
    enabled: canRead,
  })

  const uploadMutation = useMutation({
    mutationFn: (vars: {
      readonly kind: AttachmentUploadKind
      readonly file: File
    }) =>
      uploadAttachment({
        clinicId,
        patientId,
        kind: vars.kind,
        file: vars.file,
      }),
    onSuccess: async () => {
      setSelectedFile(null)
      setValidationError(false)
      if (fileInputRef.current !== null) {
        fileInputRef.current.value = ""
      }
      await invalidatePatientAttachments(queryClient, clinicId, patientId)
    },
  })

  if (!canRead) {
    return (
      <section lang={locale} dir={direction(locale)} className="grid gap-4">
        <p role="status">{translate(locale, "errors.forbidden")}</p>
      </section>
    )
  }

  function handleUpload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (selectedFile === null || !isValidAttachmentFile(selectedFile)) {
      setValidationError(true)
      return
    }
    setValidationError(false)
    uploadMutation.mutate({ kind, file: selectedFile })
  }

  const rows = listQuery.data?.data ?? []
  const total = listQuery.data?.total ?? 0
  const hasNext = page * ATTACHMENTS_PAGE_SIZE < total

  return (
    <section lang={locale} dir={direction(locale)} className="grid gap-6">
      <h2 className="text-xl font-semibold">{attachmentsT(locale, "title")}</h2>

      {canWrite && (
        <form
          className="grid gap-3 rounded-xl border border-line bg-surface p-4 sm:grid-cols-3 sm:items-end"
          onSubmit={handleUpload}
        >
          <Select
            label={attachmentsT(locale, "kind")}
            value={kind}
            onChange={(event) =>
              setKind(event.currentTarget.value as AttachmentUploadKind)
            }
            options={ATTACHMENT_UPLOAD_KINDS.map((k) => ({
              value: k,
              label: attachmentsT(locale, k),
            }))}
          />
          <label className="grid gap-1 text-sm font-medium text-ink">
            <span>{attachmentsT(locale, "selectFile")}</span>
            <input
              ref={fileInputRef}
              type="file"
              accept={ATTACHMENT_MIMES.join(",")}
              className="block min-h-11 w-full py-2 text-sm text-ink"
              onChange={(event) => {
                const file = event.currentTarget.files?.[0] ?? null
                setSelectedFile(file)
                setValidationError(false)
              }}
            />
          </label>
          <Button type="submit" disabled={uploadMutation.isPending}>
            {attachmentsT(locale, "upload")}
          </Button>
        </form>
      )}

      {validationError && (
        <p role="alert" className="text-sm text-danger">
          {attachmentsT(locale, "invalidFile")}
        </p>
      )}

      {uploadMutation.isError && (
        <p role="alert" className="text-sm text-danger">
          {translate(
            locale,
            uploadMutation.error instanceof ApiError
              ? uploadMutation.error.messageKey
              : "errors.internal",
          )}
        </p>
      )}

      {listQuery.isLoading ? (
        <Loading label={translate(locale, "services.loading")} />
      ) : listQuery.isError ? (
        <p role="alert" className="text-sm text-danger">
          {translate(
            locale,
            listQuery.error instanceof ApiError
              ? listQuery.error.messageKey
              : "errors.internal",
          )}
        </p>
      ) : rows.length === 0 ? (
        <p className="text-sm text-muted">{translate(locale, "ui.noRows")}</p>
      ) : (
        <ul className="grid gap-2">
          {rows.map((item) => (
            <li
              key={item.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-surface p-3 text-sm"
            >
              <div className="flex flex-wrap items-center gap-3">
                <span className="font-medium text-ink">
                  {attachmentsT(locale, item.kind)}
                </span>
                <bdi className="text-muted">
                  {formatFileSize(item.size, locale)}
                </bdi>
                <span dir="auto" className="text-muted">
                  {formatCairoDateTime(item.createdAt, locale)}
                </span>
              </div>
              <a
                href={attachmentContentPath(clinicId, patientId, item.id)}
                download
                className="inline-flex min-h-11 items-center font-semibold underline"
              >
                {attachmentsT(locale, "download")}
              </a>
            </li>
          ))}
        </ul>
      )}

      <div className="flex items-center justify-between gap-2">
        <Button
          variant="secondary"
          disabled={page <= 1}
          onClick={() => setPage((p) => Math.max(1, p - 1))}
        >
          {translate(locale, "services.previous")}
        </Button>
        <Button
          variant="secondary"
          disabled={!hasNext}
          onClick={() => setPage((p) => p + 1)}
        >
          {translate(locale, "services.next")}
        </Button>
      </div>
    </section>
  )
}
