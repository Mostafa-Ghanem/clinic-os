import { translate } from "@clinic-os/i18n"
import type { Health } from "@clinic-os/shared/patient-records"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { StaffMembership } from "../../clinic-session.tsx"
import { ApiError } from "../../lib/client.ts"
import arMessages from "./health/ar.json" with { type: "json" }
import enMessages from "./health/en.json" with { type: "json" }
import {
  AllergyBanner,
  canReadHealth,
  canWriteHealth,
  getPatientHealth,
  healthKey,
  invalidatePatientHealth,
  PatientHealth,
  type PatientHealthProps,
  setAllergyStatus,
  sortAllergiesSevereFirst,
} from "./health.tsx"

const CLINIC = "0195f2a0-6c1d-7a00-8000-0000000000c1"
const CLINIC_B = "0195f2a0-6c1d-7a00-8000-0000000000c2"
const PATIENT_ID = "0195f2a0-6c1d-7a00-8000-0000000000e1"
const PATIENT_B = "0195f2a0-6c1d-7a00-8000-0000000000e2"
const ALLERGY_MILD_ID = "0195f2a0-6c1d-7a00-8000-0000000000a1"
const ALLERGY_SEVERE_ID = "0195f2a0-6c1d-7a00-8000-0000000000a2"
const CONDITION_ID = "0195f2a0-6c1d-7a00-8000-0000000000d1"
const REQUEST_ID = "0195f2a0-6c1d-4a00-8000-000000000001"
const NOW = "2026-01-07T07:00:00.000Z"

const RECORDED_HEALTH: Health = {
  allergyStatus: "recorded",
  allergies: [
    {
      id: ALLERGY_MILD_ID,
      substanceText: "حساسية خفيفة تجريبية",
      substanceCode: null,
      reaction: "طفح",
      severity: "mild",
      createdAt: NOW,
    },
    {
      id: ALLERGY_SEVERE_ID,
      substanceText: "بنسلين تجريبي",
      substanceCode: null,
      reaction: "صدمة",
      severity: "severe",
      createdAt: NOW,
    },
  ],
  conditions: [
    {
      id: CONDITION_ID,
      text: "ربو تجريبي",
      icd10Code: null,
      onsetDate: "2020-05-01",
      status: "active",
      createdAt: NOW,
    },
  ],
}

function membership(
  role: StaffMembership["role"],
  clinicId = CLINIC,
): StaffMembership {
  return { clinicId, clinicName: "عيادة تجريبية", role }
}

function seededHealthClient(health: Health, clinicId = CLINIC) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, retryOnMount: false } },
  })
  client.setQueryData(healthKey(clinicId, PATIENT_ID), health)
  return client
}

function renderHealth(
  client: QueryClient,
  props: Partial<PatientHealthProps> = {},
): string {
  const merged: PatientHealthProps = {
    locale: "ar",
    clinicId: CLINIC,
    patientId: PATIENT_ID,
    membership: membership("doctor"),
    ...props,
  }
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <PatientHealth {...merged} />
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

describe("AllergyBanner states", () => {
  it("renders recorded allergies severe-first with text severity label", () => {
    const sorted = sortAllergiesSevereFirst(RECORDED_HEALTH.allergies)
    expect(sorted[0]?.severity).toBe("severe")

    const markup = renderToStaticMarkup(
      <QueryClientProvider client={seededHealthClient(RECORDED_HEALTH)}>
        <AllergyBanner clinicId={CLINIC} patientId={PATIENT_ID} locale="ar" />
      </QueryClientProvider>,
    )

    expect(markup).toContain("بنسلين تجريبي")
    expect(markup).toContain(arMessages.severe)
    expect(markup.indexOf("بنسلين تجريبي")).toBeLessThan(
      markup.indexOf("حساسية خفيفة تجريبية"),
    )
  })

  it("renders none_known and unknown states", () => {
    const noneMarkup = renderToStaticMarkup(
      <QueryClientProvider
        client={seededHealthClient({
          allergyStatus: "none_known",
          allergies: [],
          conditions: [],
        })}
      >
        <AllergyBanner clinicId={CLINIC} patientId={PATIENT_ID} locale="ar" />
      </QueryClientProvider>,
    )
    expect(noneMarkup).toContain(arMessages.none)

    const unknownMarkup = renderToStaticMarkup(
      <QueryClientProvider
        client={seededHealthClient({
          allergyStatus: "unknown",
          allergies: [],
          conditions: [],
        })}
      >
        <AllergyBanner clinicId={CLINIC} patientId={PATIENT_ID} locale="ar" />
      </QueryClientProvider>,
    )
    expect(unknownMarkup).toContain(arMessages.notAsked)
  })

  it("renders loadFailed on 500 and never looks like no known allergies", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse(
        {
          error: {
            code: "INTERNAL_ERROR",
            messageKey: "errors.internal",
            requestId: REQUEST_ID,
          },
        },
        500,
      ),
    )
    vi.stubGlobal("fetch", fetchMock)

    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, retryOnMount: false } },
    })
    let capturedError: unknown
    try {
      await getPatientHealth(CLINIC, PATIENT_ID)
    } catch (error: unknown) {
      capturedError = error
    }
    expect(capturedError).toBeInstanceOf(ApiError)
    if (!(capturedError instanceof ApiError)) {
      throw new Error("Expected ApiError")
    }
    client
      .getQueryCache()
      .build(client, { queryKey: healthKey(CLINIC, PATIENT_ID) })
      .setState({
        status: "error",
        error: capturedError,
        fetchStatus: "idle",
      })

    const errorMarkup = renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <AllergyBanner clinicId={CLINIC} patientId={PATIENT_ID} locale="ar" />
      </QueryClientProvider>,
    )
    expect(errorMarkup).toContain(arMessages.loadFailed)
    expect(errorMarkup).not.toContain(arMessages.none)

    const pendingMarkup = renderToStaticMarkup(
      <QueryClientProvider client={new QueryClient()}>
        <AllergyBanner clinicId={CLINIC} patientId={PATIENT_ID} locale="ar" />
      </QueryClientProvider>,
    )
    expect(pendingMarkup).toContain(translate("ar", "services.loading"))
    expect(pendingMarkup).not.toContain(arMessages.none)
  })
})

describe("PatientHealth permissions, English locale, invalidation and 409", () => {
  it("shows add buttons to doctor, none to nurse, and blocks secretary with zero requests", () => {
    const fetchMock = vi.fn<typeof fetch>()
    vi.stubGlobal("fetch", fetchMock)

    const doctorMarkup = renderHealth(seededHealthClient(RECORDED_HEALTH), {
      membership: membership("doctor"),
    })
    expect(doctorMarkup).toContain(arMessages.addAllergy)
    expect(doctorMarkup).toContain(arMessages.addCondition)
    expect(doctorMarkup).toContain("ربو تجريبي")

    const nurseMarkup = renderHealth(seededHealthClient(RECORDED_HEALTH), {
      membership: membership("nurse"),
    })
    expect(nurseMarkup).not.toContain(arMessages.addAllergy)
    expect(nurseMarkup).not.toContain(arMessages.addCondition)
    expect(canReadHealth(membership("nurse"), CLINIC)).toBe(true)
    expect(canWriteHealth(membership("nurse"), CLINIC)).toBe(false)

    const secretaryMarkup = renderHealth(new QueryClient(), {
      membership: membership("secretary"),
    })
    expect(secretaryMarkup).toContain(translate("ar", "errors.forbidden"))
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("renders English Allergies and conditions", () => {
    const markup = renderHealth(seededHealthClient(RECORDED_HEALTH), {
      locale: "en",
    })
    expect(markup).toContain('lang="en" dir="ltr"')
    expect(markup).toContain(enMessages.title)
  })

  it("invalidates only the matching clinic and patient health and prescription keys", async () => {
    const client = new QueryClient()
    client.setQueryData(healthKey(CLINIC, PATIENT_ID), RECORDED_HEALTH)
    client.setQueryData(["prescriptions", CLINIC, PATIENT_ID], [])
    client.setQueryData(healthKey(CLINIC, PATIENT_B), RECORDED_HEALTH)
    client.setQueryData(healthKey(CLINIC_B, PATIENT_ID), RECORDED_HEALTH)
    client.setQueryData(["prescriptions", CLINIC_B, PATIENT_ID], [])

    await invalidatePatientHealth(client, CLINIC, PATIENT_ID)

    expect(
      client.getQueryState(healthKey(CLINIC, PATIENT_ID))?.isInvalidated,
    ).toBe(true)
    expect(
      client.getQueryState(["prescriptions", CLINIC, PATIENT_ID])
        ?.isInvalidated,
    ).toBe(true)
    expect(
      client.getQueryState(healthKey(CLINIC, PATIENT_B))?.isInvalidated,
    ).toBe(false)
    expect(
      client.getQueryState(healthKey(CLINIC_B, PATIENT_ID))?.isInvalidated,
    ).toBe(false)
    expect(
      client.getQueryState(["prescriptions", CLINIC_B, PATIENT_ID])
        ?.isInvalidated,
    ).toBe(false)
  })

  it("rejects none_known with 409 while keeping the allergy list visible", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse(
        {
          error: {
            code: "CONFLICT",
            messageKey: "errors.conflict",
            requestId: REQUEST_ID,
          },
        },
        409,
      ),
    )
    vi.stubGlobal("fetch", fetchMock)

    await expect(
      setAllergyStatus(CLINIC, PATIENT_ID, "none_known"),
    ).rejects.toMatchObject({
      status: 409,
      messageKey: "errors.conflict",
    })

    const markup = renderHealth(seededHealthClient(RECORDED_HEALTH))
    expect(markup).toContain("بنسلين تجريبي")
  })
})
