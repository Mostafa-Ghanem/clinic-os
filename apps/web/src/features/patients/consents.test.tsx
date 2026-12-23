import { translate } from "@clinic-os/i18n"
import type { ClinicProfile } from "@clinic-os/shared/administration"
import type { Consent } from "@clinic-os/shared/patient-records"
import type { Patient } from "@clinic-os/shared/patients"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { StaffMembership } from "../../clinic-session.tsx"
import { ApiError } from "../../lib/client.ts"
import arMessages from "./consents/ar.json" with { type: "json" }
import {
  buildConsentPayload,
  ConsentPage,
  type ConsentPageProps,
  ConsentPrint,
  canReadConsents,
  canWriteConsents,
  consentDetailKey,
  consentHasNextPage,
  consentListKey,
  emptyConsentChoices,
  getConsent,
  invalidateConsentList,
  listConsents,
  needsGuardian,
} from "./consents.tsx"
import { patientDetailKey } from "./file.tsx"

const CLINIC = "0195f2a0-6c1d-7a00-8000-0000000000c1"
const CLINIC_B = "0195f2a0-6c1d-7a00-8000-0000000000c2"
const PATIENT_ID = "0195f2a0-6c1d-7a00-8000-0000000000e1"
const PATIENT_B = "0195f2a0-6c1d-7a00-8000-0000000000e2"
const CONSENT_ID = "0195f2a0-6c1d-7a00-8000-0000000000f1"
const REQUEST_ID = "0195f2a0-6c1d-4a00-8000-000000000001"
const CAIRO_DEC_23 = "2026-12-22T22:00:00.000Z"

const PATIENT: Patient = {
  id: PATIENT_ID,
  fullName: "مريض تجريبي أ",
  sex: "female",
  birthDate: "2008-12-24",
  phoneE164: "+201000000000",
  nationalId: null,
  address: null,
  bloodGroup: null,
  emergencyContact: null,
  createdAt: CAIRO_DEC_23,
  updatedAt: CAIRO_DEC_23,
}

const CONSENT: Consent = {
  id: CONSENT_ID,
  patientId: PATIENT_ID,
  version: 1,
  items: [
    { key: "care", accepted: true },
    { key: "records", accepted: true },
    { key: "contact", accepted: false },
    { key: "attachments", accepted: true },
    { key: "acknowledgment", accepted: true },
  ],
  signedBy: "ولي أمر تجريبي",
  guardianName: "ولي أمر تجريبي",
  signedAt: CAIRO_DEC_23,
  fileId: null,
}

const PROFILE: ClinicProfile = {
  clinic: { id: CLINIC, name: "عيادة تجريبية" },
  branches: [],
  providers: [],
}

function membership(
  role: StaffMembership["role"],
  clinicId = CLINIC,
): StaffMembership {
  return { clinicId, clinicName: "عيادة تجريبية", role }
}

function seededConsentClient(
  patient: Patient = PATIENT,
  consents: Consent[] = [],
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, retryOnMount: false } },
  })
  client.setQueryData(patientDetailKey(CLINIC, patient.id), patient)
  client.setQueryData(consentListKey(CLINIC, patient.id), {
    data: consents,
    page: 1,
    pageSize: 20,
    total: consents.length,
  })
  return client
}

function renderConsents(
  client: QueryClient,
  props: Partial<ConsentPageProps> = {},
): string {
  const merged: ConsentPageProps = {
    locale: "ar",
    shell: "app",
    clinicId: CLINIC,
    patientId: PATIENT_ID,
    membership: membership("doctor"),
    now: CAIRO_DEC_23,
    ...props,
  }
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <ConsentPage {...merged} />
    </QueryClientProvider>,
  )
}

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  })
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe("consent form and guardian boundary", () => {
  it("shows ولي الأمر for minor born 2008-12-24 on Cairo 2026-12-23 and omits it for adult born 2008-12-23", () => {
    const minorMarkup = renderConsents(seededConsentClient(PATIENT))
    expect(minorMarkup).toContain(arMessages.synthetic)
    expect(minorMarkup).toContain(arMessages.guardian)
    expect(minorMarkup).not.toContain('checked=""')

    const adultMarkup = renderConsents(
      seededConsentClient({ ...PATIENT, birthDate: "2008-12-23" }),
    )
    expect(adultMarkup).not.toContain(arMessages.guardian)
    expect(needsGuardian("2008-02-29", "2026-02-28T10:00:00.000Z")).toBe(
      "minor",
    )
    expect(needsGuardian("2008-02-29", "2026-03-01T10:00:00.000Z")).toBe(
      "adult",
    )
  })

  it("blocks unknown DOB with يلزم تاريخ الميلاد and requires all five choices", () => {
    const unknownMarkup = renderConsents(
      seededConsentClient({ ...PATIENT, birthDate: null }),
    )
    expect(unknownMarkup).toContain(arMessages.birthRequired)
    expect(unknownMarkup).not.toContain('name="consent-care"')

    expect(buildConsentPayload(emptyConsentChoices(), "adult", "")).toBeNull()
    expect(
      buildConsentPayload(
        {
          care: true,
          records: true,
          contact: false,
          attachments: true,
          acknowledgment: true,
        },
        "minor",
        "   ",
      ),
    ).toBeNull()
    expect(
      buildConsentPayload(
        {
          care: true,
          records: true,
          contact: false,
          attachments: true,
          acknowledgment: true,
        },
        "minor",
        "ولي أمر تجريبي",
      ),
    ).toMatchObject({
      version: 1,
      guardianName: "ولي أمر تجريبي",
    })
  })

  it("blocks secretary with zero requests and renders nurse read-only", () => {
    const fetchMock = vi.fn<typeof fetch>()
    vi.stubGlobal("fetch", fetchMock)

    const secretaryMarkup = renderConsents(new QueryClient(), {
      membership: membership("secretary"),
    })
    expect(secretaryMarkup).toContain(translate("ar", "errors.forbidden"))
    expect(fetchMock).not.toHaveBeenCalled()
    expect(canReadConsents(membership("secretary"), CLINIC)).toBe(false)
    expect(canReadConsents(membership("nurse"), CLINIC)).toBe(true)
    expect(canWriteConsents(membership("nurse"), CLINIC)).toBe(false)
    expect(canWriteConsents(membership("doctor"), CLINIC)).toBe(true)

    const nurseMarkup = renderConsents(
      seededConsentClient(PATIENT, [CONSENT]),
      {
        membership: membership("nurse"),
      },
    )
    expect(nurseMarkup).not.toContain('name="consent-care"')
    expect(nurseMarkup).toContain("ولي أمر تجريبي")
  })

  it("invalidates only the matching clinic and patient consent list", async () => {
    const client = new QueryClient()
    client.setQueryData(consentListKey(CLINIC, PATIENT_ID), {
      data: [CONSENT],
      page: 1,
      pageSize: 20,
      total: 1,
    })
    client.setQueryData(consentListKey(CLINIC, PATIENT_B), {
      data: [],
      page: 1,
      pageSize: 20,
      total: 0,
    })
    client.setQueryData(consentListKey(CLINIC_B, PATIENT_ID), {
      data: [],
      page: 1,
      pageSize: 20,
      total: 0,
    })

    await invalidateConsentList(client, CLINIC, PATIENT_ID)

    expect(
      client.getQueryState(consentListKey(CLINIC, PATIENT_ID))?.isInvalidated,
    ).toBe(true)
    expect(
      client.getQueryState(consentListKey(CLINIC, PATIENT_B))?.isInvalidated,
    ).toBe(false)
    expect(
      client.getQueryState(consentListKey(CLINIC_B, PATIENT_ID))?.isInvalidated,
    ).toBe(false)
  })
})

describe("consent list paging", () => {
  it("requests the second page with the server page size", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        jsonResponse({ data: [], page: 2, pageSize: 20, total: 21 }, 200),
      )
    vi.stubGlobal("fetch", fetchMock)

    const list = await listConsents(CLINIC, PATIENT_ID, 2)

    const url = String(fetchMock.mock.calls[0]?.[0])
    expect(url).toContain("page=2")
    expect(url).toContain("pageSize=20")
    expect(list.page).toBe(2)
  })

  it("enables next only while more consents remain", () => {
    expect(consentHasNextPage(1, 21)).toBe(true)
    expect(consentHasNextPage(2, 21)).toBe(false)
    expect(consentHasNextPage(1, 20)).toBe(false)
  })
})

describe("consent printable view", () => {
  it("renders clinic name, version 1, contact:false as لا, signer, and print:hidden actions", () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, retryOnMount: false } },
    })
    client.setQueryData(
      consentDetailKey(CLINIC, PATIENT_ID, CONSENT_ID),
      CONSENT,
    )
    client.setQueryData(patientDetailKey(CLINIC, PATIENT_ID), PATIENT)
    client.setQueryData(["clinic", CLINIC, "profile"], PROFILE)

    const onPrint = vi.fn()
    const markup = renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <ConsentPrint
          locale="ar"
          shell="app"
          clinicId={CLINIC}
          patientId={PATIENT_ID}
          consentId={CONSENT_ID}
          membership={membership("doctor")}
          onPrint={onPrint}
        />
      </QueryClientProvider>,
    )

    expect(markup).toContain("عيادة تجريبية")
    expect(markup).toContain(arMessages.synthetic)
    expect(markup).toContain(arMessages.version)
    expect(markup).toContain(arMessages.no)
    expect(markup).toContain("ولي أمر تجريبي")
    expect(markup).toContain("print:hidden")
    expect(markup).toContain(`>${arMessages.print}</button>`)
  })

  it("displays errors.notFound on 404 for wrong consent record", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse(
        {
          error: {
            code: "NOT_FOUND",
            messageKey: "errors.notFound",
            requestId: REQUEST_ID,
          },
        },
        404,
      ),
    )
    vi.stubGlobal("fetch", fetchMock)

    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, retryOnMount: false } },
    })
    client.setQueryData(patientDetailKey(CLINIC, PATIENT_ID), PATIENT)
    client.setQueryData(["clinic", CLINIC, "profile"], PROFILE)

    let capturedError: unknown
    try {
      await getConsent(CLINIC, PATIENT_ID, CONSENT_ID)
    } catch (error: unknown) {
      capturedError = error
    }
    expect(capturedError).toBeInstanceOf(ApiError)
    if (!(capturedError instanceof ApiError)) {
      throw new Error("Expected ApiError")
    }
    client
      .getQueryCache()
      .build(client, {
        queryKey: consentDetailKey(CLINIC, PATIENT_ID, CONSENT_ID),
      })
      .setState({
        status: "error",
        error: capturedError,
        fetchStatus: "idle",
      })

    const markup = renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <ConsentPrint
          locale="ar"
          shell="app"
          clinicId={CLINIC}
          patientId={PATIENT_ID}
          consentId={CONSENT_ID}
          membership={membership("doctor")}
        />
      </QueryClientProvider>,
    )

    expect(markup).toContain(translate("ar", "errors.notFound"))
  })
})
