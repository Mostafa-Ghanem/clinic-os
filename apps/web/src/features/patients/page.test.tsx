import { translate } from "@clinic-os/i18n"
import type { Patient } from "@clinic-os/shared/patients"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { StaffMembership } from "../../clinic-session.tsx"
import { listPatients } from "./api.ts"
import arMessages from "./ar.json" with { type: "json" }
import { FailureNotice } from "./form.tsx"
import {
  canCreatePatients,
  canReadPatients,
  changePage,
  changeSearch,
  hasNextPage,
  INITIAL_PATIENT_CHOICE,
  invalidatePatientLists,
  listQueryOf,
  PatientList,
  type PatientListProps,
  patientListKey,
} from "./page.tsx"

const CLINIC = "0195f2a0-6c1d-7a00-8000-0000000000c1"
const CLINIC_B = "0195f2a0-6c1d-7a00-8000-0000000000c2"
const PATIENT_ID = "0195f2a0-6c1d-7a00-8000-0000000000e1"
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

function membership(
  role: StaffMembership["role"],
  clinicId = CLINIC,
): StaffMembership {
  return { clinicId, clinicName: "عيادة تجريبية", role }
}

function listPage(data: Patient[], total = data.length, page = 1) {
  return { data, page, pageSize: 20, total }
}

function seeded(clinicId: string, page = 1, total = 1, data = [PATIENT]) {
  const client = new QueryClient()
  client.setQueryData(
    patientListKey(clinicId, { page, q: null }),
    listPage(data, total, page),
  )
  return client
}

function render(
  client: QueryClient,
  props: Partial<PatientListProps> = {},
): string {
  const merged: PatientListProps = {
    locale: "ar",
    clinicId: CLINIC,
    membership: membership("owner"),
    ...props,
  }
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <PatientList {...merged} />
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

describe("patient list SSR", () => {
  it("renders the Arabic heading, the synthetic name and the LTR phone", () => {
    const markup = render(seeded(CLINIC))

    expect(markup).toContain('lang="ar" dir="rtl"')
    expect(markup).toContain(">المرضى</h1>")
    expect(markup).toContain("مريض تجريبي أ")
    expect(markup).toContain('<span dir="ltr">+201000000000</span>')
  })

  it("renders the empty state when no patient matches", () => {
    const markup = render(seeded(CLINIC, 1, 0, []))
    expect(markup).toContain("لا توجد نتائج")
  })

  it("shows add to owners and secretaries but not to nurses", () => {
    const add = ">إضافة مريض</button>"
    expect(
      render(seeded(CLINIC), { membership: membership("owner") }),
    ).toContain(add)
    expect(
      render(seeded(CLINIC), { membership: membership("secretary") }),
    ).toContain(add)
    expect(
      render(seeded(CLINIC), { membership: membership("nurse") }),
    ).not.toContain(add)
  })

  it("exposes Next on page 1 of 21 and disables it on page 2", () => {
    const first = render(seeded(CLINIC, 1, 21))
    expect(first).toContain(">التالي</button>")
    expect(first).not.toMatch(/disabled=""[^>]*>التالي<\/button>/)

    expect(hasNextPage(1, 21)).toBe(true)
    expect(hasNextPage(2, 21)).toBe(false)
  })

  it("uses a caller-supplied name renderer for T1-05 links", () => {
    const markup = render(seeded(CLINIC), {
      renderPatientName: (patient) => (
        <a href={`/patients/${patient.id}`}>{patient.fullName}</a>
      ),
    })
    expect(markup).toContain(
      `<a href="/patients/${PATIENT_ID}">مريض تجريبي أ</a>`,
    )
  })

  it("renders errors.forbidden for another clinic's membership with zero requests", () => {
    const fetchMock = vi.fn<typeof fetch>()
    vi.stubGlobal("fetch", fetchMock)

    const markup = render(new QueryClient(), {
      clinicId: CLINIC_B,
      membership: membership("owner", CLINIC),
    })

    expect(markup).toContain(translate("ar", "errors.forbidden"))
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("offers a retry action in the list error state", () => {
    const markup = renderToStaticMarkup(
      <FailureNotice
        locale="ar"
        messageKey="errors.internal"
        onRetry={() => undefined}
      />,
    )
    expect(markup).toContain(translate("ar", "errors.internal"))
    expect(markup).toContain(`>${arMessages.retry}</button>`)
  })

  it("denies a missing membership and a role without patients:read", () => {
    expect(canReadPatients(null, CLINIC)).toBe(false)
    expect(canReadPatients(membership("accountant"), CLINIC)).toBe(false)
    expect(canCreatePatients(membership("nurse"), CLINIC)).toBe(false)
    expect(canCreatePatients(membership("secretary"), CLINIC)).toBe(true)
  })
})

describe("list state and invalidation", () => {
  it("invalidates only the given clinic's patient lists after a create", () => {
    const client = new QueryClient()
    client.setQueryData(
      patientListKey(CLINIC, INITIAL_PATIENT_CHOICE),
      listPage([PATIENT]),
    )
    client.setQueryData(
      patientListKey(CLINIC_B, INITIAL_PATIENT_CHOICE),
      listPage([]),
    )

    void invalidatePatientLists(client, CLINIC)

    expect(
      client.getQueryState(patientListKey(CLINIC, INITIAL_PATIENT_CHOICE))
        ?.isInvalidated,
    ).toBe(true)
    expect(
      client.getQueryState(patientListKey(CLINIC_B, INITIAL_PATIENT_CHOICE))
        ?.isInvalidated,
    ).toBe(false)
  })

  it("issues page 1 when the search changes from page 3", async () => {
    const reset = changeSearch(changePage(INITIAL_PATIENT_CHOICE, 3), "٠١٠٠")
    expect(reset).toEqual({ page: 1, q: "٠١٠٠" })

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(jsonResponse(listPage([]), 200))
    vi.stubGlobal("fetch", fetchMock)
    await listPatients(CLINIC, listQueryOf(reset))

    const url = String(fetchMock.mock.calls[0]?.[0])
    expect(url).toContain("page=1")
    expect(url).toContain("q=%D9%A0%D9%A1%D9%A0%D9%A0")
  })

  it("omits q for an empty search", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(jsonResponse(listPage([]), 200))
    vi.stubGlobal("fetch", fetchMock)

    await listPatients(
      CLINIC,
      listQueryOf(changeSearch(INITIAL_PATIENT_CHOICE, null)),
    )

    expect(String(fetchMock.mock.calls[0]?.[0])).not.toContain("q=")
  })
})
