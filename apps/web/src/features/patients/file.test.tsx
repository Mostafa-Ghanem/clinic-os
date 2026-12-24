import { translate } from "@clinic-os/i18n"
import type { Patient } from "@clinic-os/shared/patients"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { StaffMembership } from "../../clinic-session.tsx"
import { ApiError } from "../../lib/client.ts"
import { getPatient, patchPatient } from "./api.ts"
import fileAr from "./file/ar.json" with { type: "json" }
import fileEn from "./file/en.json" with { type: "json" }
import {
  canEditPatients,
  invalidatePatientFile,
  PatientFileLayout,
  type PatientFileLayoutProps,
  PatientSummary,
  patientDetailKey,
  patientSectionHref,
  patientSections,
  visiblePatientSections,
} from "./file.tsx"
import { patientToFormValues, submitPatientForm } from "./form.tsx"
import { INITIAL_PATIENT_CHOICE, PatientList, patientListKey } from "./page.tsx"

const CLINIC = "0195f2a0-6c1d-7a00-8000-0000000000c1"
const CLINIC_B = "0195f2a0-6c1d-7a00-8000-0000000000c2"
const PATIENT_ID = "0195f2a0-6c1d-7a00-8000-0000000000e1"
const NOW = "2026-01-07T07:00:00.000Z"

const PATIENT: Patient = {
  id: PATIENT_ID,
  fullName: "مريض تجريبي أ",
  sex: "female",
  birthDate: "2010-01-01",
  phoneE164: "+201000000000",
  nationalId: null,
  address: null,
  bloodGroup: null,
  emergencyContact: null,
  createdAt: NOW,
  updatedAt: NOW,
}

function membership(
  role: StaffMembership["role"],
  clinicId = CLINIC,
): StaffMembership {
  return { clinicId, clinicName: "عيادة تجريبية", role }
}

function seededClient(patient: Patient = PATIENT, clinicId = CLINIC) {
  const client = new QueryClient()
  client.setQueryData(patientDetailKey(clinicId, patient.id), patient)
  return client
}

function renderFile(
  client: QueryClient,
  props: Partial<PatientFileLayoutProps> = {},
): string {
  const merged: PatientFileLayoutProps = {
    locale: "ar",
    shell: "app",
    clinicId: CLINIC,
    patientId: PATIENT_ID,
    membership: membership("owner"),
    activeSection: "summary",
    children: (
      <PatientSummary
        locale={props.locale ?? "ar"}
        clinicId={props.clinicId ?? CLINIC}
        patientId={props.patientId ?? PATIENT_ID}
        membership={
          props.membership === undefined
            ? membership("owner")
            : props.membership
        }
      />
    ),
    ...props,
  }
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <PatientFileLayout {...merged} />
    </QueryClientProvider>,
  )
}

const REQUEST_ID = "0195f2a0-6c1d-4a00-8000-000000000001"

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  })
}

function errorEnvelope(code: "NOT_FOUND" | "CONFLICT", messageKey: string) {
  return {
    error: {
      code,
      messageKey,
      requestId: REQUEST_ID,
    },
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe("patient file header and summary SSR", () => {
  it("renders English birth date 2010-01-01 without UTC date drift, LTR islands, and selected summary link", () => {
    const markup = renderFile(seededClient(), { locale: "en" })

    expect(markup).toContain('lang="en" dir="ltr"')
    expect(markup).toContain(fileEn.file)
    expect(markup).toContain("January 1, 2010")
    expect(markup).not.toContain("2009-12-31")
    expect(markup).toContain('<bdi dir="ltr">+201000000000</bdi>')
    // The record ID means nothing to staff, so it is only ever part of links.
    expect(markup).not.toContain(`>${PATIENT_ID}<`)
    expect(markup).toContain(
      `href="/app/patients/${PATIENT_ID}" aria-current="page"`,
    )
  })

  it("renders Arabic RTL layout and omits null demographics and missing birthDate", () => {
    const minimal: Patient = {
      ...PATIENT,
      birthDate: null,
      phoneE164: null,
    }
    const markup = renderFile(seededClient(minimal), { locale: "ar" })

    expect(markup).toContain('lang="ar" dir="rtl"')
    expect(markup).toContain(fileAr.file)
    expect(markup).toContain("مريض تجريبي أ")
    expect(markup).not.toContain("تاريخ الميلاد")
    expect(markup).not.toContain("الرقم القومي")
    expect(markup).not.toContain("فصيلة الدم")
    expect(markup).not.toContain("جهة اتصال الطوارئ")
  })

  it("allows nurse to open summary without edit and allows secretary to edit", () => {
    const editLabel = `>${translate("ar", "services.edit")}</button>`
    const nurseMarkup = renderFile(seededClient(), {
      membership: membership("nurse"),
    })
    const secretaryMarkup = renderFile(seededClient(), {
      membership: membership("secretary"),
    })

    expect(nurseMarkup).toContain(fileAr.summary)
    expect(nurseMarkup).not.toContain(editLabel)
    expect(canEditPatients(membership("nurse"), CLINIC)).toBe(false)

    expect(secretaryMarkup).toContain(fileAr.summary)
    expect(secretaryMarkup).toContain(editLabel)
    expect(canEditPatients(membership("secretary"), CLINIC)).toBe(true)
  })

  it("filters patientSections by role in contract order", () => {
    expect(patientSections.map((s) => s.key)).toEqual([
      "summary",
      "health",
      "visits",
      "consents",
      "attachments",
      "billing",
      "access",
    ])
    expect(
      visiblePatientSections(membership("secretary"), CLINIC).map((s) => s.key),
    ).toEqual(["summary", "billing"])
    expect(
      visiblePatientSections(membership("nurse"), CLINIC).map((s) => s.key),
    ).toEqual(["summary", "health", "visits", "consents", "attachments"])
    expect(
      visiblePatientSections(membership("doctor"), CLINIC).map((s) => s.key),
    ).toEqual(["summary", "health", "visits", "consents", "attachments"])
    expect(
      visiblePatientSections(membership("owner"), CLINIC).map((s) => s.key),
    ).toEqual([
      "summary",
      "health",
      "visits",
      "consents",
      "attachments",
      "billing",
      "access",
    ])
  })

  it("renders loading state when query is pending", () => {
    const markup = renderFile(new QueryClient())
    expect(markup).toContain(translate("ar", "services.loading"))
  })

  it("blocks wrong clinic membership with zero API calls", () => {
    const fetchMock = vi.fn<typeof fetch>()
    vi.stubGlobal("fetch", fetchMock)

    const markup = renderFile(new QueryClient(), {
      clinicId: CLINIC_B,
      membership: membership("owner", CLINIC),
    })

    expect(markup).toContain(translate("ar", "errors.forbidden"))
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("displays errors.notFound on 404 after authorized request", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        jsonResponse(errorEnvelope("NOT_FOUND", "errors.notFound"), 404),
      )
    vi.stubGlobal("fetch", fetchMock)

    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, retryOnMount: false } },
    })
    let capturedError: unknown
    try {
      await getPatient(CLINIC, PATIENT_ID)
    } catch (error: unknown) {
      capturedError = error
    }
    expect(capturedError).toBeInstanceOf(ApiError)
    if (!(capturedError instanceof ApiError)) {
      throw new Error("Expected ApiError")
    }
    client
      .getQueryCache()
      .build(client, { queryKey: patientDetailKey(CLINIC, PATIENT_ID) })
      .setState({
        status: "error",
        error: capturedError,
        fetchStatus: "idle",
      })

    const markup = renderFile(client)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(markup).toContain(translate("ar", "errors.notFound"))
  })

  it("preserves /reception versus /app in tab and list row links", () => {
    expect(patientSectionHref("reception", PATIENT_ID)).toBe(
      `/reception/patients/${PATIENT_ID}`,
    )
    expect(patientSectionHref("app", PATIENT_ID)).toBe(
      `/app/patients/${PATIENT_ID}`,
    )

    const receptionMarkup = renderFile(seededClient(), {
      shell: "reception",
      membership: membership("secretary"),
    })
    expect(receptionMarkup).toContain(
      `href="/reception/patients/${PATIENT_ID}"`,
    )
    expect(receptionMarkup).toContain(
      `href="/reception/patients/${PATIENT_ID}/billing"`,
    )

    const listClient = new QueryClient()
    listClient.setQueryData(patientListKey(CLINIC, INITIAL_PATIENT_CHOICE), {
      data: [PATIENT],
      page: 1,
      pageSize: 20,
      total: 1,
    })
    const listMarkup = renderToStaticMarkup(
      <QueryClientProvider client={listClient}>
        <PatientList
          locale="ar"
          clinicId={CLINIC}
          membership={membership("secretary")}
          renderPatientName={(patient) => (
            <a href={patientSectionHref("reception", patient.id)}>
              {patient.fullName}
            </a>
          )}
        />
      </QueryClientProvider>,
    )
    expect(listMarkup).toContain(
      `<a href="/reception/patients/${PATIENT_ID}">مريض تجريبي أ</a>`,
    )
  })
})

describe("patient file edit and invalidation", () => {
  it("invalidates only the target clinic detail and list queries on edit success", async () => {
    const client = new QueryClient()
    client.setQueryData(patientDetailKey(CLINIC, PATIENT_ID), PATIENT)
    client.setQueryData(patientListKey(CLINIC, INITIAL_PATIENT_CHOICE), {
      data: [PATIENT],
      page: 1,
      pageSize: 20,
      total: 1,
    })
    client.setQueryData(patientDetailKey(CLINIC_B, PATIENT_ID), PATIENT)
    client.setQueryData(patientListKey(CLINIC_B, INITIAL_PATIENT_CHOICE), {
      data: [],
      page: 1,
      pageSize: 20,
      total: 0,
    })

    await invalidatePatientFile(client, CLINIC, PATIENT_ID)

    expect(
      client.getQueryState(patientDetailKey(CLINIC, PATIENT_ID))?.isInvalidated,
    ).toBe(true)
    expect(
      client.getQueryState(patientListKey(CLINIC, INITIAL_PATIENT_CHOICE))
        ?.isInvalidated,
    ).toBe(true)
    expect(
      client.getQueryState(patientDetailKey(CLINIC_B, PATIENT_ID))
        ?.isInvalidated,
    ).toBe(false)
    expect(
      client.getQueryState(patientListKey(CLINIC_B, INITIAL_PATIENT_CHOICE))
        ?.isInvalidated,
    ).toBe(false)
  })

  it("returns failed status on rejected edit so the edit dialog stays open", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        jsonResponse(errorEnvelope("CONFLICT", "errors.conflict"), 409),
      )
    vi.stubGlobal("fetch", fetchMock)

    const values = {
      ...patientToFormValues(PATIENT),
      fullName: "مريض تجريبي معدل",
    }
    const outcome = await submitPatientForm(values, PATIENT, {
      confirmed: null,
      findDuplicates: async () => ({ data: [] }),
      save: (save) => {
        if (save.mode !== "edit") {
          throw new Error("Expected edit")
        }
        return patchPatient(CLINIC, PATIENT_ID, save.input)
      },
    })

    expect(outcome).toEqual({
      status: "failed",
      messageKey: "errors.conflict",
    })
  })
})
