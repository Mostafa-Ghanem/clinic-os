import { translate } from "@clinic-os/i18n"
import {
  type Attachment,
  MAX_ATTACHMENT_SIZE_BYTES,
} from "@clinic-os/shared/patient-records"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { StaffMembership } from "../../clinic-session.tsx"
import arMessages from "./attachments/ar.json" with { type: "json" }
import enMessages from "./attachments/en.json" with { type: "json" }
import {
  attachmentContentPath,
  attachmentsListKey,
  formatFileSize,
  isValidAttachmentFile,
  PatientAttachments,
  submitAttachmentUpload,
} from "./attachments.tsx"

const CLINIC = "0195f2a0-6c1d-7a00-8000-0000000000c1"
const PATIENT_ID = "0195f2a0-6c1d-7a00-8000-0000000000e1"
const ATT_ID = "0195f2a0-6c1d-7a00-8000-0000000000a1"
const NOW = "2026-01-07T07:00:00.000Z"

const JPEG_ATTACHMENT: Attachment = {
  id: ATT_ID,
  kind: "image",
  mime: "image/jpeg",
  size: 3,
  createdAt: NOW,
}

function membership(
  role: StaffMembership["role"],
  clinicId = CLINIC,
): StaffMembership {
  return { clinicId, clinicName: "عيادة تجريبية", role }
}

function seeded(rows: Attachment[] = [JPEG_ATTACHMENT]) {
  const client = new QueryClient()
  client.setQueryData(attachmentsListKey(CLINIC, PATIENT_ID, 1), {
    data: rows,
    page: 1,
    pageSize: 20,
    total: rows.length,
  })
  return client
}

function makeFakeFile(size: number, type: string, name = "test.bin"): File {
  const file = new File(["x"], name, { type })
  Object.defineProperty(file, "size", { value: size })
  return file
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe("patient attachments SSR & permissions", () => {
  it("renders JPEG size 3 with Arabic download and relative scoped link", () => {
    const markup = renderToStaticMarkup(
      <QueryClientProvider client={seeded()}>
        <PatientAttachments
          locale="ar"
          clinicId={CLINIC}
          patientId={PATIENT_ID}
          membership={membership("doctor")}
        />
      </QueryClientProvider>,
    )

    expect(markup).toContain(arMessages.download)
    expect(markup).toContain(
      `href="${attachmentContentPath(CLINIC, PATIENT_ID, ATT_ID)}"`,
    )
    expect(markup).toContain('<bdi class="text-muted">3 بايت</bdi>')
    expect(markup).toContain(arMessages.upload)
  })

  it("renders English heading and labels when locale is en", () => {
    const markup = renderToStaticMarkup(
      <QueryClientProvider client={seeded()}>
        <PatientAttachments
          locale="en"
          clinicId={CLINIC}
          patientId={PATIENT_ID}
          membership={membership("owner")}
        />
      </QueryClientProvider>,
    )

    expect(markup).toContain('lang="en" dir="ltr"')
    expect(markup).toContain(`>${enMessages.title}</h2>`)
    expect(markup).toContain(enMessages.download)
  })

  it("shows upload to doctor, download-only to nurse, and zero fetches/links to secretary", () => {
    const fetchSpy = vi.fn<typeof fetch>()
    vi.stubGlobal("fetch", fetchSpy)

    const nurseMarkup = renderToStaticMarkup(
      <QueryClientProvider client={seeded()}>
        <PatientAttachments
          locale="ar"
          clinicId={CLINIC}
          patientId={PATIENT_ID}
          membership={membership("nurse")}
        />
      </QueryClientProvider>,
    )
    expect(nurseMarkup).toContain(arMessages.download)
    expect(nurseMarkup).not.toContain(`>${arMessages.upload}</button>`)

    const secretaryMarkup = renderToStaticMarkup(
      <QueryClientProvider client={new QueryClient()}>
        <PatientAttachments
          locale="ar"
          clinicId={CLINIC}
          patientId={PATIENT_ID}
          membership={membership("secretary")}
        />
      </QueryClientProvider>,
    )
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(secretaryMarkup).toContain(translate("ar", "errors.forbidden"))
    expect(secretaryMarkup).not.toContain(arMessages.download)
  })

  it("excludes consent from upload options while supporting consent metadata display", () => {
    const markup = renderToStaticMarkup(
      <QueryClientProvider
        client={seeded([{ ...JPEG_ATTACHMENT, kind: "consent" }])}
      >
        <PatientAttachments
          locale="ar"
          clinicId={CLINIC}
          patientId={PATIENT_ID}
          membership={membership("doctor")}
        />
      </QueryClientProvider>,
    )

    expect(markup).toContain(arMessages.consent)
    expect(markup).not.toContain('value="consent"')
  })
})

describe("patient attachments upload validation & cache invalidation", () => {
  it("rejects sizes 0 and 20971521 with invalidFile and zero POSTs", async () => {
    const fetchSpy = vi.fn<typeof fetch>()
    vi.stubGlobal("fetch", fetchSpy)
    const queryClient = new QueryClient()

    const zeroFile = makeFakeFile(0, "application/pdf")
    const tooBigFile = makeFakeFile(
      MAX_ATTACHMENT_SIZE_BYTES + 1,
      "application/pdf",
    )

    expect(isValidAttachmentFile(zeroFile)).toBe(false)
    expect(isValidAttachmentFile(tooBigFile)).toBe(false)

    const resZero = await submitAttachmentUpload({
      clinicId: CLINIC,
      patientId: PATIENT_ID,
      kind: "lab",
      file: zeroFile,
      queryClient,
    })
    const resBig = await submitAttachmentUpload({
      clinicId: CLINIC,
      patientId: PATIENT_ID,
      kind: "lab",
      file: tooBigFile,
      queryClient,
    })

    expect(resZero).toEqual({ ok: false, reason: "invalid_file" })
    expect(resBig).toEqual({ ok: false, reason: "invalid_file" })
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it("sends 20971520 PDF as raw bytes with application/pdf and invalidates only matching patient keys", async () => {
    const pdfFile = makeFakeFile(
      MAX_ATTACHMENT_SIZE_BYTES,
      "application/pdf",
      "report.pdf",
    )
    const fetchSpy = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          data: {
            id: ATT_ID,
            kind: "lab",
            mime: "application/pdf",
            size: MAX_ATTACHMENT_SIZE_BYTES,
            createdAt: NOW,
          },
        }),
        { status: 201 },
      ),
    )
    vi.stubGlobal("fetch", fetchSpy)

    const queryClient = new QueryClient()
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries")

    const result = await submitAttachmentUpload({
      clinicId: CLINIC,
      patientId: PATIENT_ID,
      kind: "lab",
      file: pdfFile,
      queryClient,
    })

    expect(result.ok).toBe(true)
    expect(fetchSpy).toHaveBeenCalledWith(
      `/v1/clinics/${CLINIC}/patients/${PATIENT_ID}/attachments?kind=lab`,
      {
        credentials: "same-origin",
        method: "POST",
        headers: { "Content-Type": "application/pdf" },
        body: pdfFile,
      },
    )
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: ["attachments", CLINIC, PATIENT_ID],
    })
  })

  it("retains failure reason on mocked 400 without invalidating", async () => {
    const pdfFile = makeFakeFile(100, "application/pdf")
    const fetchSpy = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          error: {
            code: "VALIDATION_ERROR",
            messageKey: "errors.validation",
            requestId: "c8081953-2181-4436-8fc6-3c3c50ad50ab",
          },
        }),
        { status: 400 },
      ),
    )
    vi.stubGlobal("fetch", fetchSpy)

    const queryClient = new QueryClient()
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries")

    const result = await submitAttachmentUpload({
      clinicId: CLINIC,
      patientId: PATIENT_ID,
      kind: "image",
      file: pdfFile,
      queryClient,
    })

    expect(result).toEqual({ ok: false, reason: "errors.validation" })
    expect(invalidateSpy).not.toHaveBeenCalled()
  })
})

describe("attachment size", () => {
  it("states a unit, with Western digits in Arabic", () => {
    expect(formatFileSize(70, "en")).toBe("70 byte")
    expect(formatFileSize(1536, "en")).toBe("1.5 kB")
    expect(formatFileSize(2_097_152, "ar")).toContain("2")
    expect(formatFileSize(2_097_152, "ar")).not.toMatch(/[\u0660-\u0669]/)
  })
})
