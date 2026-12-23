import { translate } from "@clinic-os/i18n"
import { appointmentStatusSchema } from "@clinic-os/shared/appointments"
import { EXPENSE_CATEGORIES } from "@clinic-os/shared/billing"
import {
  ATTACHMENT_KINDS,
  AUDIT_ACTIONS,
  AUDIT_ENTITIES,
  type AuditEvent,
  MEDICAL_ACCESS_SOURCES,
  type MedicalAccess,
} from "@clinic-os/shared/patient-records"
import { previsitStatusSchema } from "@clinic-os/shared/previsit"
import { serviceSchema } from "@clinic-os/shared/services"
import { waitlistEntryStatusSchema } from "@clinic-os/shared/waitlist"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  type AuditFilterChoice,
  AuditHistory,
  accessSourceLabel,
  actionLabel,
  auditCodeLabel,
  buildAuditQueryString,
  canReadAudit,
  entityLabel,
  formatAuditSummary,
  getAuditEvents,
  getMedicalAccessHistory,
  getStaffDirectory,
  INITIAL_AUDIT_FILTER,
  PatientAccessHistory,
  withAuditFilter,
} from "./page.tsx"

const CLINIC_A = "0195f2a0-6c1d-7a00-8000-0000000000c1"
const CLINIC_B = "0195f2a0-6c1d-7a00-8000-0000000000c2"
const STAFF_1 = "0195f2a0-6c1d-7a00-8000-0000000000a1"
const PATIENT_1 = "0195f2a0-6c1d-7a00-8000-0000000000e1"
const EVENT_1 = "0195f2a0-6c1d-7a00-8000-0000000000f1"
const EVENT_2 = "0195f2a0-6c1d-7a00-8000-0000000000f2"
const EVENT_3 = "0195f2a0-6c1d-7a00-8000-0000000000f3"
const ACCESS_1 = "0195f2a0-6c1d-7a00-8000-0000000000f4"
const ENTITY_ID = "0195f2a0-6c1d-7a00-8000-0000000000d1"
const REQUEST_ID = "c8081953-2181-4436-8fc6-3c3c50ad50ab"
const STAFF_NAME = "د. سارة أحمد"

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  })
}

function seededAuditClient(
  clinicId: string,
  events: readonly AuditEvent[],
  filter: AuditFilterChoice = INITIAL_AUDIT_FILTER,
  staff = [{ userId: STAFF_1, name: STAFF_NAME, active: true }],
): QueryClient {
  const client = new QueryClient()
  client.setQueryData(["audit", clinicId, "staff-directory"], { data: staff })
  client.setQueryData(["audit", clinicId, "events", filter], {
    data: [...events],
    page: filter.page,
    pageSize: 20,
    total: events.length,
  })
  return client
}

function seededAccessClient(
  clinicId: string,
  patientId: string,
  rows: readonly MedicalAccess[],
  page = 1,
): QueryClient {
  const client = new QueryClient()
  client.setQueryData(["audit", clinicId, "staff-directory"], {
    data: [{ userId: STAFF_1, name: STAFF_NAME, active: true }],
  })
  client.setQueryData(["audit", clinicId, "medical-access", patientId, page], {
    data: [...rows],
    page,
    pageSize: 20,
    total: rows.length,
  })
  return client
}

describe("audit history and medical access history", () => {
  it("resolves exhaustive labels in Arabic and English", () => {
    for (const entity of AUDIT_ENTITIES) {
      expect(entityLabel("ar", entity).trim()).not.toBe("")
      expect(entityLabel("en", entity).trim()).not.toBe("")
    }
    for (const action of AUDIT_ACTIONS) {
      expect(actionLabel("ar", action).trim()).not.toBe("")
      expect(actionLabel("en", action).trim()).not.toBe("")
    }
    for (const source of MEDICAL_ACCESS_SOURCES) {
      expect(accessSourceLabel("ar", source).trim()).not.toBe("")
      expect(accessSourceLabel("en", source).trim()).not.toBe("")
    }
    expect(entityLabel("ar", "payment_refund")).toBe("استرداد دفعة")
    expect(entityLabel("en", "payment_refund")).toBe("Payment refund")
    expect(entityLabel("ar", "charge_void")).toBe("إلغاء رسوم")
    expect(entityLabel("en", "charge_void")).toBe("Charge void")
  })

  it("shows statuses, fields and kinds in words, never as stored names", () => {
    expect(
      formatAuditSummary({ fromStatus: "in_room", toStatus: "done" }, "ar"),
    ).toBe("الحالة: داخل الكشف ← تمّ")
    expect(
      formatAuditSummary({ fromStatus: "in_room", toStatus: "done" }, "en"),
    ).toBe("Status: In room → Done")
    expect(
      formatAuditSummary({ fields: ["phoneE164", "sex"], kind: "lab" }, "ar"),
    ).toBe("الحقول: رقم الموبايل، النوع (ذكر/أنثى) · النوع: تحليل")
    expect(
      formatAuditSummary(
        { fields: ["laterField", "otherLaterField"], kind: "later" },
        "ar",
      ),
    ).toBe("الحقول: بيان آخر · النوع: نوع آخر")
  })

  it("has a word for every status, kind and field the server records", () => {
    const codes = {
      status: [
        ...appointmentStatusSchema.options,
        ...waitlistEntryStatusSchema.options,
        ...previsitStatusSchema.options,
      ],
      kind: [...EXPENSE_CATEGORIES, ...ATTACHMENT_KINDS],
      field: [
        ...Object.keys(serviceSchema.shape).filter((name) => name !== "id"),
        ..."active address advice allergyStatus answers appointmentId birthDate bloodGroup bookingMode branchId complaint date deletedAt depositPiastres diagnoses displayName emergencyContact endTime endsAt exam fullName history icd10Code items licenseNo name nationalId nextVisitDate notes onsetDate patientId phone phoneE164 plan printedAt providerId publicBio published reaction reason reminderChannel remindersEnabled role roomId serviceId severity sex slotMin smsFallback source specialtyCode startTime startsAt status substanceCode substanceText text vitals weekday".split(
          " ",
        ),
      ],
    }
    for (const group of ["status", "kind", "field"] as const)
      for (const locale of ["ar", "en"] as const)
        for (const code of codes[group])
          expect(auditCodeLabel(locale, group, code), code).not.toBe(
            auditCodeLabel(locale, group, "not_a_code"),
          )
  })

  it("puts a deposit that needs review first in the summary", () => {
    const summary = { amountPiastres: 5000, needsReview: true } as const
    expect(formatAuditSummary(summary, "ar")).toMatch(
      /^عربون مدفوع يحتاج مراجعة/,
    )
    expect(formatAuditSummary(summary, "en")).toMatch(
      /^Paid deposit needs review/,
    )
  })

  it("renders refund 1500, cash difference -10, missing actor as النظام, and Cairo time", () => {
    const events: AuditEvent[] = [
      {
        id: EVENT_1,
        actorId: STAFF_1,
        entity: "payment_refund",
        entityId: ENTITY_ID,
        action: "create",
        createdAt: "2026-01-06T22:00:00.000Z",
        summary: { amountPiastres: 1500, method: "cash" },
      },
      {
        id: EVENT_2,
        actorId: null,
        entity: "cashbox_session",
        entityId: ENTITY_ID,
        action: "status_change",
        createdAt: "2026-01-07T08:30:00.000Z",
        summary: { differencePiastres: -10 },
      },
      {
        id: EVENT_3,
        actorId: "0195f2a0-6c1d-7a00-8000-000000000099",
        entity: "service",
        entityId: ENTITY_ID,
        action: "update",
        createdAt: "2026-01-07T09:00:00.000Z",
        summary: { fields: ["pricePiastres"] },
      },
    ]
    const client = seededAuditClient(CLINIC_A, events)
    const html = renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <AuditHistory
          locale="ar"
          membership={{ clinicId: CLINIC_A, role: "owner" }}
        />
      </QueryClientProvider>,
    )

    expect(html).toContain('dir="rtl"')
    expect(html).toContain("سجل التعديلات")
    expect(html).not.toContain('value="medical_file_view"')
    expect(html).toContain(STAFF_NAME)
    expect(html).toContain("استرداد دفعة")
    expect(html).toContain("15.00")
    expect(html).toContain("فرق الخزنة")
    expect(html).toContain("-0.10")
    expect(html).toContain("النظام")
    expect(html).toContain("00:00")
  })

  it("renders English Audit log and LTR direction", () => {
    const client = seededAuditClient(CLINIC_A, [])
    const html = renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <AuditHistory
          locale="en"
          membership={{ clinicId: CLINIC_A, role: "owner" }}
        />
      </QueryClientProvider>,
    )

    expect(html).toContain('dir="ltr"')
    expect(html).toContain("Audit log")
    expect(html).toContain(translate("en", "ui.noRows"))
  })

  it("forbids secretary and doctor with zero network requests", () => {
    const fetchMock = vi.fn()
    vi.stubGlobal("fetch", fetchMock)

    for (const role of ["secretary", "doctor"] as const) {
      expect(canReadAudit(role)).toBe(false)
      const client = new QueryClient()
      const auditHtml = renderToStaticMarkup(
        <QueryClientProvider client={client}>
          <AuditHistory locale="ar" membership={{ clinicId: CLINIC_A, role }} />
        </QueryClientProvider>,
      )
      const accessHtml = renderToStaticMarkup(
        <QueryClientProvider client={client}>
          <PatientAccessHistory
            locale="ar"
            membership={{ clinicId: CLINIC_A, role }}
            patientId={PATIENT_1}
          />
        </QueryClientProvider>,
      )
      expect(auditHtml).toContain(translate("ar", "errors.forbidden"))
      expect(accessHtml).toContain(translate("ar", "errors.forbidden"))
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("resets to page 1 when any filter changes and omits invalid dates", () => {
    const paged = withAuditFilter(INITIAL_AUDIT_FILTER, { page: 3 })
    expect(paged.page).toBe(3)

    expect(withAuditFilter(paged, { entity: "payment_refund" }).page).toBe(1)
    expect(withAuditFilter(paged, { actorId: STAFF_1 }).page).toBe(1)
    expect(withAuditFilter(paged, { date: "2026-01-07" }).page).toBe(1)

    const qs = buildAuditQueryString({
      entity: "payment_refund",
      actorId: STAFF_1,
      date: "not-a-date",
      page: 2,
    })
    expect(qs).toBe(
      `page=2&pageSize=20&entity=payment_refund&actorId=${STAFF_1}`,
    )
  })

  it("clears rows when switching clinics", () => {
    const event: AuditEvent = {
      id: EVENT_1,
      actorId: STAFF_1,
      entity: "payment_refund",
      entityId: ENTITY_ID,
      action: "create",
      createdAt: "2026-01-07T08:00:00.000Z",
      summary: { amountPiastres: 1500 },
    }
    const client = seededAuditClient(CLINIC_A, [event])

    const htmlA = renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <AuditHistory
          locale="ar"
          membership={{ clinicId: CLINIC_A, role: "owner" }}
        />
      </QueryClientProvider>,
    )
    expect(htmlA).toContain("<table")
    expect(htmlA).toContain("15.00")

    const htmlB = renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <AuditHistory
          locale="ar"
          membership={{ clinicId: CLINIC_B, role: "owner" }}
        />
      </QueryClientProvider>,
    )
    expect(htmlB).not.toContain("<table")
    expect(htmlB).not.toContain("15.00")
    expect(htmlB).toContain(translate("ar", "services.loading"))
  })

  it("renders PatientAccessHistory rows and error state", () => {
    const accessRows: MedicalAccess[] = [
      {
        id: ACCESS_1,
        actorId: STAFF_1,
        source: "attachment_download",
        createdAt: "2026-01-07T10:15:00.000Z",
      },
    ]
    const client = seededAccessClient(CLINIC_A, PATIENT_1, accessRows)
    const html = renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <PatientAccessHistory
          locale="ar"
          membership={{ clinicId: CLINIC_A, role: "owner" }}
          patientId={PATIENT_1}
        />
      </QueryClientProvider>,
    )
    expect(html).toContain("سجل الاطلاع على الملف")
    expect(html).toContain(STAFF_NAME)
    expect(html).toContain("تنزيل مرفق (محاولة اطلاع)")

    const emptyClient = seededAccessClient(CLINIC_A, PATIENT_1, [])
    const emptyHtml = renderToStaticMarkup(
      <QueryClientProvider client={emptyClient}>
        <PatientAccessHistory
          locale="en"
          membership={{ clinicId: CLINIC_A, role: "owner" }}
          patientId={PATIENT_1}
        />
      </QueryClientProvider>,
    )
    expect(emptyHtml).toContain("File access history")
    expect(emptyHtml).toContain(translate("en", "ui.noRows"))
  })

  it("calls audit, staff-directory, and medical-access endpoints via apiRequest", async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input.toString()
      if (url.includes("/staff-directory")) {
        return jsonResponse({
          data: [{ userId: STAFF_1, name: STAFF_NAME, active: true }],
        })
      }
      if (url.includes("/medical-access")) {
        return jsonResponse({
          data: [
            {
              id: ACCESS_1,
              actorId: STAFF_1,
              source: "visits",
              createdAt: "2026-01-07T10:15:00.000Z",
            },
          ],
          page: 1,
          pageSize: 20,
          total: 1,
        })
      }
      if (url.includes("/audit")) {
        return jsonResponse({
          data: [],
          page: 1,
          pageSize: 20,
          total: 0,
        })
      }
      return jsonResponse(
        {
          error: {
            code: "NOT_FOUND",
            message: "Not found",
            requestId: REQUEST_ID,
          },
        },
        404,
      )
    })
    vi.stubGlobal("fetch", fetchMock)

    const staff = await getStaffDirectory(CLINIC_A)
    expect(staff.data).toHaveLength(1)

    const events = await getAuditEvents(CLINIC_A, {
      entity: "payment_refund",
      actorId: STAFF_1,
      date: "2026-01-07",
      page: 1,
    })
    expect(events.total).toBe(0)

    const access = await getMedicalAccessHistory(CLINIC_A, PATIENT_1, 1)
    expect(access.data[0]?.source).toBe("visits")
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })
})
