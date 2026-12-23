import { translate } from "@clinic-os/i18n"
import type { Patient } from "@clinic-os/shared/patients"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, describe, expect, it, vi } from "vitest"
import { ApiError } from "../../lib/client.ts"
import { createPatient, findPatientDuplicates } from "./api.ts"
import arMessages from "./ar.json" with { type: "json" }
import enMessages from "./en.json" with { type: "json" }
import {
  buildPatientInput,
  FailureNotice,
  normalizeMobile,
  PatientForm,
  type PatientFormValues,
  patientToFormValues,
  submitPatientForm,
} from "./form.tsx"

const CLINIC = "0195f2a0-6c1d-7a00-8000-0000000000c1"
const PATIENT_ID = "0195f2a0-6c1d-7a00-8000-0000000000e1"
const MATCH_ID = "0195f2a0-6c1d-7a00-8000-0000000000e2"
const NOW = "2026-01-07T07:00:00.000Z"

const PATIENT: Patient = {
  id: PATIENT_ID,
  fullName: "مريض تجريبي أ",
  sex: "female",
  birthDate: "1990-05-01",
  phoneE164: "+201000000000",
  nationalId: null,
  address: null,
  bloodGroup: null,
  emergencyContact: null,
  createdAt: NOW,
  updatedAt: NOW,
}

const CREATE_VALUES: PatientFormValues = {
  fullName: "مريض تجريبي ب",
  sex: "male",
  birthDate: "",
  phone: "٠١٠٠٠٠٠٠٠٠٠",
  nationalId: "",
  address: "",
  bloodGroup: "",
  emergencyName: "",
  emergencyPhone: "",
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  })
}

describe("patient form SSR", () => {
  it("renders the Arabic create form with the full-name label", () => {
    const markup = renderToStaticMarkup(
      <PatientForm
        locale="ar"
        clinicId={CLINIC}
        current={null}
        pending={false}
        onSave={() => Promise.resolve()}
        onCancel={() => undefined}
      />,
    )

    expect(markup).toContain('lang="ar" dir="rtl"')
    expect(markup).toContain(`>${translate("ar", "services.save")}</button>`)
    expect(markup).toContain(">الاسم الكامل</label>")
  })

  it("prefills edit values and keeps the phone field LTR", () => {
    const markup = renderToStaticMarkup(
      <PatientForm
        locale="ar"
        clinicId={CLINIC}
        current={PATIENT}
        pending={false}
        onSave={() => Promise.resolve()}
        onCancel={() => undefined}
      />,
    )

    expect(markup).toContain('value="مريض تجريبي أ"')
    const phone = markup.match(/<input[^>]*name="phoneE164"[^>]*>/)?.[0] ?? ""
    expect(phone).toContain('dir="ltr"')
    expect(phone).toContain('value="+201000000000"')
  })

  it("renders the English full-name label", () => {
    const markup = renderToStaticMarkup(
      <PatientForm
        locale="en"
        clinicId={CLINIC}
        current={null}
        pending={false}
        onSave={() => Promise.resolve()}
        onCancel={() => undefined}
      />,
    )

    expect(markup).toContain('lang="en" dir="ltr"')
    expect(markup).toContain(">Full name</label>")
  })

  it("shows a failure with a localized retry action", () => {
    const ar = renderToStaticMarkup(
      <FailureNotice
        locale="ar"
        messageKey="errors.conflict"
        onRetry={() => undefined}
      />,
    )
    expect(ar).toContain('role="alert"')
    expect(ar).toContain(translate("ar", "errors.conflict"))
    expect(ar).toContain(`>${arMessages.retry}</button>`)

    const en = renderToStaticMarkup(
      <FailureNotice
        locale="en"
        messageKey="errors.internal"
        onRetry={() => undefined}
      />,
    )
    expect(en).toContain(`>${enMessages.retry}</button>`)
    expect(enMessages.retry).toBe("Try again")
  })

  it("keeps the ar and en dictionaries in key parity", () => {
    expect(Object.keys(enMessages).sort()).toEqual(
      Object.keys(arMessages).sort(),
    )
  })
})

describe("canonical input", () => {
  it("converts Arabic-Indic local mobile to +20 canonical form", () => {
    expect(normalizeMobile("٠١٠٠٠٠٠٠٠٠٠")).toBe("+201000000000")
    expect(normalizeMobile("  01000000000  ")).toBe("+201000000000")
  })

  it("maps a blank phone to null", () => {
    expect(normalizeMobile("   ")).toBeNull()
    const built = buildPatientInput({ ...CREATE_VALUES, phone: "  " }, null)
    expect(built.kind === "ok" && built.save.input.phoneE164).toBeNull()
  })

  it("rejects a non-canonical mobile and a half-filled emergency pair", () => {
    const badPhone = buildPatientInput(
      { ...CREATE_VALUES, phone: "+201300000000" },
      null,
    )
    expect(badPhone).toMatchObject({ kind: "invalid", invalid: ["phone"] })

    const halfEmergency = buildPatientInput(
      { ...CREATE_VALUES, emergencyName: "قريب تجريبي" },
      null,
    )
    expect(halfEmergency).toMatchObject({
      kind: "invalid",
      invalid: ["emergency"],
    })
  })

  it("treats an empty emergency pair as null", () => {
    const built = buildPatientInput(CREATE_VALUES, null)
    expect(built.kind === "ok" && built.save.input.emergencyContact).toBeNull()
  })

  it("prefills values from the record without reformatting", () => {
    const values = patientToFormValues(PATIENT)
    expect(values.phone).toBe("+201000000000")
    expect(values.birthDate).toBe("1990-05-01")
  })
})

describe("duplicate confirmation and submit", () => {
  it("stops before the POST until the staff member confirms the matches", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse(
          {
            data: [
              {
                id: MATCH_ID,
                fullName: "مريض تجريبي أ",
                matchedOn: ["phoneE164"],
              },
            ],
          },
          200,
        ),
      )
      .mockResolvedValueOnce(jsonResponse({ data: PATIENT }, 201))
    vi.stubGlobal("fetch", fetchMock)
    const save = vi.fn(() => Promise.resolve())

    const first = await submitPatientForm(CREATE_VALUES, null, {
      confirmed: null,
      findDuplicates: (request) => findPatientDuplicates(CLINIC, request),
      save,
    })
    expect(first.status).toBe("duplicates")
    expect(save).not.toHaveBeenCalled()
    expect(fetchMock).toHaveBeenCalledTimes(1)

    const built = buildPatientInput(CREATE_VALUES, null)
    if (first.status !== "duplicates" || built.kind !== "ok") {
      throw new Error("expected a duplicate outcome")
    }
    expect(first.signature).toBe(built.signature)
    const second = await submitPatientForm(CREATE_VALUES, null, {
      confirmed: first.signature,
      findDuplicates: (request) => findPatientDuplicates(CLINIC, request),
      save: (saved) =>
        saved.mode === "create"
          ? createPatient(CLINIC, saved.input)
          : Promise.reject(new Error("unexpected edit")),
    })
    expect(second.status).toBe("saved")
    expect(fetchMock).toHaveBeenCalledTimes(2)
    const body = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body)) as {
      phoneE164: string
    }
    expect(body.phoneE164).toBe("+201000000000")
  })

  it("sends excludeId and only the changed keys on edit", () => {
    const values = { ...patientToFormValues(PATIENT), address: "شارع تجريبي" }
    const built = buildPatientInput(values, PATIENT)

    expect(built.kind).toBe("ok")
    if (built.kind !== "ok") return
    expect(built.save.mode).toBe("edit")
    expect(Object.keys(built.save.input)).toEqual(["address"])
    expect(built.request.excludeId).toBe(PATIENT_ID)
  })

  it("reports unchanged edits without any request", async () => {
    const fetchMock = vi.fn<typeof fetch>()
    vi.stubGlobal("fetch", fetchMock)

    const outcome = await submitPatientForm(
      patientToFormValues(PATIENT),
      PATIENT,
      {
        confirmed: null,
        findDuplicates: (request) => findPatientDuplicates(CLINIC, request),
        save: () => Promise.resolve(),
      },
    )

    expect(outcome).toEqual({ status: "unchanged" })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("maps a 409 on save to errors.conflict and keeps the values", async () => {
    const values = { ...CREATE_VALUES }
    const outcome = await submitPatientForm(values, null, {
      confirmed: null,
      findDuplicates: () => Promise.resolve({ data: [] }),
      save: () =>
        Promise.reject(new ApiError(409, "CONFLICT", "errors.conflict")),
    })

    expect(outcome).toEqual({ status: "failed", messageKey: "errors.conflict" })
    expect(values).toEqual(CREATE_VALUES)
  })

  it("does not save when the duplicate check fails", async () => {
    const save = vi.fn(() => Promise.resolve())
    const outcome = await submitPatientForm(CREATE_VALUES, null, {
      confirmed: null,
      findDuplicates: () =>
        Promise.reject(new ApiError(500, "INTERNAL_ERROR", "errors.internal")),
      save,
    })

    expect(outcome).toEqual({ status: "failed", messageKey: "errors.internal" })
    expect(save).not.toHaveBeenCalled()
  })

  it("changes the confirmation signature when any value changes", () => {
    const first = buildPatientInput(CREATE_VALUES, null)
    const second = buildPatientInput(
      { ...CREATE_VALUES, address: "شارع تجريبي" },
      null,
    )
    expect(first.kind === "ok" && second.kind === "ok").toBe(true)
    if (first.kind === "ok" && second.kind === "ok") {
      expect(first.signature).not.toBe(second.signature)
    }
  })
})
