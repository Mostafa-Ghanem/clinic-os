import { translate } from "@clinic-os/i18n"
import type { ClinicProfile } from "@clinic-os/shared/administration"
import type { Patient } from "@clinic-os/shared/patients"
import type { PrescriptionDto } from "@clinic-os/shared/prescriptions"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { StaffMembership } from "../../clinic-session.tsx"
import arMessages from "./print/ar.json" with { type: "json" }
import {
  clinicProfileKey,
  executePrintIntent,
  PrescriptionPrintView,
  pageRuleForPaper,
  parsePaperQuery,
  prescriptionPrintKey,
  printPatientKey,
  resolveStaffPrintUrl,
} from "./print.tsx"

const CLINIC = "0195f2a0-6c1d-7a00-8000-0000000000c1"
const CLINIC_B = "0195f2a0-6c1d-7a00-8000-0000000000c2"
const PATIENT_ID = "0195f2a0-6c1d-7a00-8000-0000000000e1"
const VISIT_ID = "0195f2a0-6c1d-7a00-8000-0000000000f1"
const PROVIDER_ID = "0195f2a0-6c1d-7a00-8000-0000000000a1"
const BRANCH_ID = "0195f2a0-6c1d-7a00-8000-0000000000b1"
const RX_ID = "0195f2a0-6c1d-7a00-8000-000000000011"
const ITEM_1 = "0195f2a0-6c1d-7a00-8000-000000000021"
const DRUG_A = "0195f2a0-6c1d-7a00-8000-0000000000d1"
const STAMP = "2026-01-07T07:00:00.000Z"
const REQUEST_ID = "c8081953-2181-4436-8fc6-3c3c50ad50ab"

const PROFILE: ClinicProfile = {
  clinic: { id: CLINIC, name: "عيادة تجريبية" },
  branches: [
    {
      id: BRANCH_ID,
      name: "فرع المعادي",
      address: "١٠ شارع النصر",
      phone: "+201000000001",
    },
  ],
  providers: [
    {
      id: PROVIDER_ID,
      displayName: "د. أحمد تجريبي",
      specialtyCode: "باطنة",
      licenseNo: "LIC-9001",
    },
  ],
}

const PATIENT: Patient = {
  id: PATIENT_ID,
  fullName: "مريض تجريبي أ",
  sex: "female",
  birthDate: "1996-01-01",
  phoneE164: "+201000000000",
  nationalId: null,
  address: null,
  bloodGroup: null,
  emergencyContact: null,
  createdAt: STAMP,
  updatedAt: STAMP,
}

const RX: PrescriptionDto = {
  id: RX_ID,
  visitId: VISIT_ID,
  patientId: PATIENT_ID,
  providerId: PROVIDER_ID,
  branchId: null,
  visitAt: STAMP,
  advice: "راحة تامة",
  nextVisitDate: "2026-01-14",
  printedAt: null,
  updatedAt: STAMP,
  items: [
    {
      id: ITEM_1,
      position: 1,
      drugId: DRUG_A,
      freeText: null,
      dose: "1 tab",
      frequency: "BID",
      duration: "5 days",
      route: "oral",
      drugLabel: { nameAr: "دواء تجريبي أ", nameEn: "Synthetic Drug A" },
    },
  ],
  checks: [],
}

function membership(
  role: StaffMembership["role"],
  clinicId = CLINIC,
): StaffMembership {
  return { clinicId, clinicName: "عيادة تجريبية", role }
}

function seededClient(includeProfile = true): QueryClient {
  const client = new QueryClient()
  client.setQueryData(prescriptionPrintKey(CLINIC, PATIENT_ID, VISIT_ID), RX)
  client.setQueryData(printPatientKey(CLINIC, PATIENT_ID), PATIENT)
  if (includeProfile) {
    client.setQueryData(clinicProfileKey(CLINIC), PROFILE)
  }
  return client
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe("prescription print SSR & validation", () => {
  it("shows clinic name, doctor name, license number, and A5 rule by default in Arabic", () => {
    const markup = renderToStaticMarkup(
      <QueryClientProvider client={seededClient()}>
        <PrescriptionPrintView
          locale="ar"
          clinicId={CLINIC}
          patientId={PATIENT_ID}
          visitId={VISIT_ID}
          membership={membership("doctor")}
        />
      </QueryClientProvider>,
    )

    expect(markup).toContain('lang="ar" dir="rtl"')
    expect(markup).toContain("عيادة تجريبية")
    expect(markup).toContain("د. أحمد تجريبي")
    expect(markup).toContain("LIC-9001")
    expect(markup).toContain("@page { size: A5; }")
    expect(markup).toContain("دواء تجريبي أ")
  })

  it("uses A4 @page rule when paper=a4 is specified", () => {
    const markup = renderToStaticMarkup(
      <QueryClientProvider client={seededClient()}>
        <PrescriptionPrintView
          locale="ar"
          clinicId={CLINIC}
          patientId={PATIENT_ID}
          visitId={VISIT_ID}
          membership={membership("owner")}
          paper="a4"
        />
      </QueryClientProvider>,
    )

    expect(markup).toContain(pageRuleForPaper("a4"))
    expect(markup).toContain("@page { size: A4; }")
  })

  it("keeps print button disabled when profile failed", async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    client.setQueryData(prescriptionPrintKey(CLINIC, PATIENT_ID, VISIT_ID), RX)
    client.setQueryData(printPatientKey(CLINIC, PATIENT_ID), PATIENT)
    await client
      .fetchQuery({
        queryKey: clinicProfileKey(CLINIC),
        queryFn: () => Promise.reject(new Error("profile failed")),
      })
      .catch(() => undefined)

    const markup = renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <PrescriptionPrintView
          locale="ar"
          clinicId={CLINIC}
          patientId={PATIENT_ID}
          visitId={VISIT_ID}
          membership={membership("doctor")}
        />
      </QueryClientProvider>,
    )

    expect(markup).not.toContain("د. أحمد تجريبي")
    expect(markup).toContain(`disabled=""`)
  })

  it("refuses to print without the patient's name", async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, retryOnMount: false } },
    })
    client.setQueryData(prescriptionPrintKey(CLINIC, PATIENT_ID, VISIT_ID), RX)
    client.setQueryData(clinicProfileKey(CLINIC), PROFILE)
    await client
      .fetchQuery({
        queryKey: printPatientKey(CLINIC, PATIENT_ID),
        queryFn: () => Promise.reject(new Error("patient failed")),
      })
      .catch(() => undefined)
    const markup = renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <PrescriptionPrintView
          locale="ar"
          clinicId={CLINIC}
          patientId={PATIENT_ID}
          visitId={VISIT_ID}
          membership={membership("doctor")}
        />
      </QueryClientProvider>,
    )
    expect(markup).toContain("دواء تجريبي أ")
    expect(markup).toContain('disabled=""')
    expect(markup).toContain('role="alert"')
  })

  it("renders localized 400 view without fetch on bad paper query", () => {
    const fetchSpy = vi.fn<typeof fetch>()
    vi.stubGlobal("fetch", fetchSpy)

    expect(parsePaperQuery("a3")).toBeNull()
    const markup = renderToStaticMarkup(
      <QueryClientProvider client={new QueryClient()}>
        <PrescriptionPrintView
          locale="ar"
          clinicId={CLINIC}
          patientId={PATIENT_ID}
          visitId={VISIT_ID}
          membership={membership("doctor")}
          paper="a3"
        />
      </QueryClientProvider>,
    )

    expect(fetchSpy).not.toHaveBeenCalled()
    expect(markup).toContain(translate("ar", "errors.validation"))
  })

  it("makes zero fetches for anonymous or foreign clinic", () => {
    const fetchSpy = vi.fn<typeof fetch>()
    vi.stubGlobal("fetch", fetchSpy)

    const anonMarkup = renderToStaticMarkup(
      <QueryClientProvider client={new QueryClient()}>
        <PrescriptionPrintView
          locale="ar"
          clinicId={CLINIC}
          patientId={PATIENT_ID}
          visitId={VISIT_ID}
          membership={null}
        />
      </QueryClientProvider>,
    )
    expect(anonMarkup).toContain(arMessages.staffOnly)

    const foreignMarkup = renderToStaticMarkup(
      <QueryClientProvider client={new QueryClient()}>
        <PrescriptionPrintView
          locale="ar"
          clinicId={CLINIC}
          patientId={PATIENT_ID}
          visitId={VISIT_ID}
          membership={membership("doctor", CLINIC_B)}
        />
      </QueryClientProvider>,
    )
    expect(foreignMarkup).toContain(translate("ar", "errors.forbidden"))
    expect(fetchSpy).not.toHaveBeenCalled()
  })
})

describe("prescription print intent & staff link copy", () => {
  it("builds exact current-origin staff URL ending ?paper=a4 without tokens or notes", () => {
    const url = resolveStaffPrintUrl(
      "https://clinic.example",
      `/app/clinics/${CLINIC}/patients/${PATIENT_ID}/visits/${VISIT_ID}/prescription/print?token=leak`,
      "a4",
    )

    expect(url).toBe(
      `https://clinic.example/app/clinics/${CLINIC}/patients/${PATIENT_ID}/visits/${VISIT_ID}/prescription/print?paper=a4`,
    )
    expect(url).not.toContain("token")
    expect(url).not.toContain("راحة")
  })

  it("invokes print callback once on 200 and zero times on 409", async () => {
    const onPrint = vi.fn()
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ data: { ...RX, printedAt: STAMP } }), {
          status: 200,
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            error: {
              code: "CONFLICT",
              messageKey: "errors.conflict",
              requestId: REQUEST_ID,
            },
          }),
          { status: 409 },
        ),
      )
    vi.stubGlobal("fetch", fetchMock)

    const okResult = await executePrintIntent({
      clinicId: CLINIC,
      patientId: PATIENT_ID,
      visitId: VISIT_ID,
      paper: "a5",
      expectedUpdatedAt: STAMP,
      onPrint,
    })
    expect(okResult.ok).toBe(true)
    expect(onPrint).toHaveBeenCalledTimes(1)

    const conflictResult = await executePrintIntent({
      clinicId: CLINIC,
      patientId: PATIENT_ID,
      visitId: VISIT_ID,
      paper: "a5",
      expectedUpdatedAt: STAMP,
      onPrint,
    })
    expect(conflictResult).toEqual({
      ok: false,
      errorKey: "errors.conflict",
    })
    expect(onPrint).toHaveBeenCalledTimes(1)
  })
})
