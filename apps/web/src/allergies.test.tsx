import { cairoDate } from "@clinic-os/shared/free-slots"
import type { Health } from "@clinic-os/shared/patient-records"
import { describe, expect, it } from "vitest"
import { STAFF_SESSION_QUERY_KEY } from "./clinic-session.tsx"
import { patientDetailKey } from "./features/patients/file.tsx"
import { healthKey } from "./features/patients/health.tsx"
import { APP_CLINIC, renderApp, signedInClient } from "./test-app.tsx"

const PATIENT = "018f0f0f-0000-7000-8000-00000000a001"
const PROVIDER = "018f0f0f-0000-7000-8000-00000000a002"
const STATES: ReadonlyArray<readonly [string, Health, string]> = [
  [
    "recorded",
    {
      allergyStatus: "recorded",
      conditions: [],
      allergies: [
        {
          id: "018f0f0f-0000-7000-8000-00000000a005",
          substanceText: "بنسلين",
          substanceCode: null,
          reaction: null,
          severity: "severe",
          createdAt: "2026-12-24T08:00:00.000Z",
        },
      ],
    },
    "بنسلين",
  ],
  [
    "none known",
    { allergyStatus: "none_known", allergies: [], conditions: [] },
    "لا توجد حساسية معروفة",
  ],
  [
    "not recorded",
    { allergyStatus: "unknown", allergies: [], conditions: [] },
    "الحساسية غير مسجلة",
  ],
]

function seededClient(health: Health) {
  const client = signedInClient("doctor")
  client.setQueryData(healthKey(APP_CLINIC, PATIENT), health)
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
  client.setQueryData(["appointments", APP_CLINIC, "options"], {
    data: {
      branches: [],
      providers: [{ id: PROVIDER, name: "د. تجريبي", isSelf: true }],
      services: [],
      rooms: [],
    },
  })
  const today = cairoDate(new Date().toISOString())
  client.setQueryData(
    ["appointments", APP_CLINIC, "home", today, PROVIDER],
    [
      {
        id: "018f0f0f-0000-7000-8000-00000000a003",
        patientId: PATIENT,
        patientName: "مريض تجريبي",
        // Arrived for a time that has passed: still the patient to see.
        startsAt: "2020-01-01T08:00:00.000Z",
        endsAt: "2020-01-01T08:30:00.000Z",
        status: "arrived",
        bookingCode: "ABCD0123EF45",
      },
    ],
  )
  return client
}

describe.each(STATES)("allergies %s", (_name, health, text) => {
  it.each([`/app/patients/${PATIENT}`, `/app/clinics/${APP_CLINIC}/home`])(
    "are stated on %s",
    async (path) => {
      expect(await renderApp(path, seededClient(health))).toContain(text)
    },
  )
})

describe("allergies for a role without medical access", () => {
  it.each([
    ["app", `/app/patients/${PATIENT}`],
    ["reception", `/reception/patients/${PATIENT}`],
    ["home", `/app/clinics/${APP_CLINIC}/home`],
  ])("are named as restricted on %s, never left blank", async (_name, path) => {
    const client = seededClient({
      allergyStatus: "none_known",
      allergies: [],
      conditions: [],
    })
    client.setQueryData(
      STAFF_SESSION_QUERY_KEY,
      signedInClient("secretary").getQueryData(STAFF_SESSION_QUERY_KEY),
    )
    const markup = await renderApp(path, client)
    expect(markup).toContain("للفريق الطبي فقط")
    expect(markup).not.toContain("لا توجد حساسية معروفة")
  })
})
