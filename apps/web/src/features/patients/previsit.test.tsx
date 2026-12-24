import type { PrevisitForm } from "@clinic-os/shared/previsit"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { PrevisitAnswers, previsitKey, TodayBookings } from "./previsit.tsx"

const CLINIC = "018f0f0f-0000-7000-8000-00000000d001"
const APPOINTMENT = "018f0f0f-0000-7000-8000-00000000d002"

const FORM: PrevisitForm = {
  id: "018f0f0f-0000-7000-8000-00000000d003",
  appointmentId: APPOINTMENT,
  patientId: "018f0f0f-0000-7000-8000-00000000d004",
  status: "submitted",
  expiresAt: "2026-12-26T08:00:00.000Z",
  submittedAt: "2026-12-24T08:00:00.000Z",
  reviewedAt: null,
  details: null,
  medical: { complaint: "صداع تجريبي" },
}

function markup(role: "doctor" | "secretary", form: PrevisitForm) {
  const client = new QueryClient()
  client.setQueryData(previsitKey(CLINIC, APPOINTMENT), form)
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <PrevisitAnswers
        locale="ar"
        clinicId={CLINIC}
        appointmentId={APPOINTMENT}
        membership={{ clinicId: CLINIC, clinicName: "عيادة تجريبية", role }}
      />
    </QueryClientProvider>,
  )
}

describe("pre-visit answers", () => {
  it("says they are the patient's words and never reads blank as none", () => {
    const shown = markup("doctor", FORM)
    expect(shown).toContain("كتبها المريض")
    expect(shown).toContain("صداع تجريبي")
    expect(shown).toContain("لم يكتب المريض شيئًا")
    expect(shown).not.toContain("لا توجد حساسية")
    expect(shown).not.toContain("<button")
  })

  it("says permission is missing, not that nothing was entered", () => {
    const shown = markup("secretary", { ...FORM, medical: null })
    expect(shown).toContain("ليس لديك صلاحية")
    expect(shown).not.toContain("لم يكتب المريض شيئًا")
  })
})

describe("today's bookings on the patient page", () => {
  it("keeps the booking code readable so a quoted one can be found", () => {
    const markup = renderToStaticMarkup(
      <TodayBookings
        locale="ar"
        rows={[
          {
            id: "0195f2a0-6c1d-7a00-8000-000000000001",
            branchId: "0195f2a0-6c1d-7a00-8000-0000000000b1",
            patientId: "0195f2a0-6c1d-7a00-8000-0000000000a1",
            patientName: "مريض تجريبي",
            providerId: "0195f2a0-6c1d-7a00-8000-0000000000d1",
            serviceId: "0195f2a0-6c1d-7a00-8000-0000000000e1",
            roomId: null,
            startsAt: "2026-12-24T08:00:00.000Z",
            endsAt: "2026-12-24T08:30:00.000Z",
            status: "confirmed",
            source: "phone",
            bookingCode: "ABCD0123EF45",
            notes: null,
            createdAt: "2026-12-24T07:00:00.000Z",
            updatedAt: "2026-12-24T07:00:00.000Z",
          },
        ]}
      />,
    )
    expect(markup).toContain("مواعيد اليوم")
    expect(markup).toContain('dir="ltr">ABCD0123EF45<')
  })
})
