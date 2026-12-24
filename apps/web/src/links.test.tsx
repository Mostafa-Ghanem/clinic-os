import { cairoDate } from "@clinic-os/shared/free-slots"
import { describe, expect, it } from "vitest"
import { patientDetailKey } from "./features/patients/file.tsx"
import { dayKey } from "./features/scheduling/doctor-day.tsx"
import { receptionDayKey } from "./features/scheduling/reception.tsx"
import {
  APP_CLINIC,
  hrefsOf,
  renderApp,
  routeExists,
  signedInClient,
} from "./test-app.tsx"

const PATIENT = "018f0f0f-0000-7000-8000-00000000a001"
const PROVIDER = "018f0f0f-0000-7000-8000-00000000a002"
const today = cairoDate(new Date().toISOString())

function seededClient() {
  const client = signedInClient("owner")
  const row = {
    id: "018f0f0f-0000-7000-8000-00000000a003",
    patientId: PATIENT,
    patientName: "مريض تجريبي",
    providerId: PROVIDER,
    startsAt: "2099-01-01T08:00:00.000Z",
    endsAt: "2099-01-01T08:30:00.000Z",
    status: "booked",
    bookingCode: "ABCD0123EF45",
  }
  const list = { data: [row], page: 1, pageSize: 20, total: 1 }
  client.setQueryData(["appointments", APP_CLINIC, "options"], {
    data: {
      branches: [],
      providers: [{ id: PROVIDER, name: "د. تجريبي", isSelf: true }],
      services: [],
      rooms: [],
    },
  })
  client.setQueryData(
    ["appointments", APP_CLINIC, "home", today, PROVIDER],
    [row],
  )
  const query = { date: today, branchId: null, page: 1 }
  client.setQueryData(
    dayKey(APP_CLINIC, { ...query, providerId: PROVIDER }),
    list,
  )
  client.setQueryData(
    receptionDayKey(APP_CLINIC, { ...query, providerId: null }),
    list,
  )
  return client
}

describe("links between staff screens", () => {
  it.each([
    [`/app/clinics/${APP_CLINIC}/home`, `/app/patients/${PATIENT}`],
    [`/app/clinics/${APP_CLINIC}/calendar`, `/app/patients/${PATIENT}`],
    [
      `/reception/clinics/${APP_CLINIC}/appointments`,
      `/reception/patients/${PATIENT}`,
    ],
  ])("%s opens the patient and has no dead link", async (path, patient) => {
    const hrefs = hrefsOf(await renderApp(path, seededClient()))
    expect(routeExists(`/app/clinics/${APP_CLINIC}/patients/${PATIENT}`)).toBe(
      false,
    )
    expect(hrefs).toContain(patient)
    expect(hrefs.filter((href) => !routeExists(href))).toEqual([])
  })

  it.each(["app", "reception"])(
    "has no dead tab on the owner's patient file under /%s",
    async (shell) => {
      const client = signedInClient("owner")
      client.setQueryData(patientDetailKey(APP_CLINIC, PATIENT), {
        id: PATIENT,
        fullName: "مريض تجريبي",
        sex: "male",
        birthDate: null,
        phoneE164: null,
        nationalId: null,
        address: null,
        bloodGroup: null,
        emergencyContact: null,
      })
      const hrefs = hrefsOf(
        await renderApp(`/${shell}/patients/${PATIENT}`, client),
      )
      expect(hrefs).toContain(`/${shell}/patients/${PATIENT}/access`)
      expect(hrefs.filter((href) => !routeExists(href))).toEqual([])
    },
  )

  it.each(["/app", "/reception"])(
    "leads from %s to every section the role may open, and no dead one",
    async (path) => {
      const hrefs = hrefsOf(await renderApp(path, signedInClient("secretary")))
      const base = `/reception/clinics/${APP_CLINIC}`
      expect(hrefs).toEqual(
        expect.arrayContaining([
          `${base}/appointments`,
          `${base}/waiting-room`,
          `${base}/cashbox`,
          `${base}/quick-pay`,
          "/reception/patients",
        ]),
      )
      // One link to the patients, not one per address.
      expect(hrefs).not.toContain("/app/patients")
      expect(hrefs.some((href) => href.endsWith("/settings"))).toBe(false)
      expect(hrefs.filter((href) => !routeExists(href))).toEqual([])
    },
  )

  it("marks the open section, and offers the clinic's own sections elsewhere", async () => {
    const day = await renderApp(`/app/clinics/${APP_CLINIC}/home`)
    expect(day).toMatch(
      new RegExp(`href="/app/clinics/${APP_CLINIC}/home" aria-current="page"`),
    )
    expect(day.match(/aria-current="page"/g)).toHaveLength(1)
    const other = await renderApp(`/app/clinics/${PATIENT}/home`)
    expect(other).toContain("هذه الصفحة تخص عيادة لا تعمل فيها")
    expect(hrefsOf(other)).toContain(`/app/clinics/${APP_CLINIC}/home`)
  })

  it("names row buttons as actions and puts cancel behind a dialog", async () => {
    const markup = await renderApp(
      `/reception/clinics/${APP_CLINIC}/appointments`,
      seededClient(),
    )
    expect(markup).toContain(">أكّد الموعد</button>")
    expect(markup).toContain(">سجّل الوصول</button>")
    expect(markup).not.toContain(">ملغى</button>")
    expect(markup).toMatch(/aria-haspopup="dialog"[^>]*>إلغاء الموعد</)
  })

  it("answers an unknown address in Arabic with a way back", async () => {
    const markup = await renderApp("/app/nothing-here")
    expect(markup).toContain("الصفحة غير موجودة")
    expect(markup).toContain('href="/app"')
    expect(markup.match(/<h1/g)).toHaveLength(1)
  })
})
