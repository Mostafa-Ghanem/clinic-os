import type { ClinicNumbers } from "@clinic-os/shared/numbers"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import {
  A,
  B,
  config,
  createFixture,
  type Fixture,
  fid,
} from "../patient-links/fixture.ts"
import { registerNumbersRoutes } from "./routes.ts"

let fixture: Fixture

const otherBranch = fid(0xa500)
const path = `/v1/clinics/${A.clinic}/numbers`

// Winter dates: Cairo is UTC+2, so 22:00Z is already the next local day.
const RANGE = "from=2024-01-10&to=2024-01-11"

async function read(query: string): Promise<ClinicNumbers> {
  const res = await fixture.request("owner", `${path}?${query}`)
  expect(res.status).toBe(200)
  return ((await res.json()) as { data: ClinicNumbers }).data
}

beforeAll(async () => {
  fixture = await createFixture((app, db) =>
    registerNumbersRoutes(app, { database: db.database, config }),
  )
  const { admin } = fixture.db
  await admin.query(
    "INSERT INTO branches (id,clinic_id,name) VALUES ($1,$2,'فرع ثان')",
    [otherBranch, A.clinic],
  )
  const appointment = (
    n: number,
    start: string,
    status: string,
    b = A.branch,
  ) =>
    admin.query(
      `INSERT INTO appointments (id,clinic_id,patient_id,provider_id,service_id,branch_id,starts_at,ends_at,status,source,booking_code)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$7::timestamptz + interval '30 minutes',$8,'phone',$9)`,
      [
        fid(0xa600 + n),
        A.clinic,
        A.patient,
        A.provider,
        A.service,
        b,
        start,
        status,
        `NUM${String(n).padStart(9, "0")}`,
      ],
    )
  await appointment(1, "2024-01-10T08:00:00Z", "done")
  await appointment(2, "2024-01-10T08:30:00Z", "no_show")
  await appointment(3, "2024-01-10T09:00:00Z", "cancelled")
  await appointment(4, "2024-01-10T10:00:00Z", "booked")
  await appointment(5, "2024-01-09T22:00:00Z", "done", otherBranch)
  // Outside the range: 22:00Z on the 11th is the 12th in Cairo.
  await appointment(6, "2024-01-11T22:00:00Z", "done")

  await admin.query(
    "UPDATE patients SET created_at = '2024-01-10T07:00:00Z' WHERE clinic_id = $1",
    [A.clinic],
  )
  const payment = (n: number, branch: string, amount: number, when: string) =>
    admin.query(
      `INSERT INTO payments (id,clinic_id,patient_id,branch_id,amount_piastres,method,receipt_no,received_by,created_at)
       VALUES ($1,$2,$3,$4,$5,'card',$6,$7,$8)`,
      [
        fid(0xa700 + n),
        A.clinic,
        A.patient,
        branch,
        amount,
        `R-NUM-${n}`,
        fixture.users.owner,
        when,
      ],
    )
  await payment(1, A.branch, 15000, "2024-01-10T09:00:00Z")
  await payment(2, otherBranch, 5000, "2024-01-11T09:00:00Z")
  await payment(3, A.branch, 99999, "2024-01-12T09:00:00Z")
  await admin.query(
    `INSERT INTO payment_refunds (id,clinic_id,patient_id,payment_id,amount_piastres,reason,created_by,request_key,created_at)
     VALUES ($1,$2,$3,$4,2500,'سبب تجريبي',$5,$6,'2024-01-11T10:00:00Z')`,
    [
      fid(0xa800),
      A.clinic,
      A.patient,
      fid(0xa701),
      fixture.users.owner,
      fid(0xa801),
    ],
  )
})

afterAll(async () => {
  await fixture?.db.close()
})

describe("clinic numbers", () => {
  it("reports revenue, attendance, new patients and busy hours", async () => {
    const numbers = await read(RANGE)
    expect(numbers.revenue).toEqual({
      collectedPiastres: 20000,
      refundedPiastres: 2500,
      netPiastres: 17500,
    })
    expect(numbers.attendance).toEqual({
      attended: 2,
      noShow: 1,
      cancelled: 1,
      unresolved: 1,
      rateBasisPoints: 6667,
    })
    expect(numbers.newPatients).toBe(1)
    // 2024-01-10 is a Wednesday (ISO 3); hours are Cairo wall time.
    expect(numbers.busyHours).toEqual([
      { weekday: 3, hour: 0, appointments: 1 },
      { weekday: 3, hour: 10, appointments: 2 },
      { weekday: 3, hour: 12, appointments: 1 },
    ])
  })

  it("filters by branch", async () => {
    const numbers = await read(`${RANGE}&branchId=${otherBranch}`)
    expect(numbers.revenue.netPiastres).toBe(5000)
    expect(numbers.attendance.attended).toBe(1)
    // The patient's first appointment was at this branch.
    expect(numbers.newPatients).toBe(1)
    expect((await read(`${RANGE}&branchId=${A.branch}`)).newPatients).toBe(0)
  })

  it("returns an empty rate for a quiet range and validates it", async () => {
    const quiet = await read("from=2023-01-01&to=2023-01-01")
    expect(quiet.attendance.rateBasisPoints).toBeNull()
    expect(quiet.busyHours).toEqual([])
    for (const bad of [
      "from=2024-01-11&to=2024-01-10",
      "from=2022-01-01&to=2024-01-01",
      "from=2024-01-10",
      `${RANGE}&from=2024-01-10`,
    ]) {
      expect((await fixture.request("owner", `${path}?${bad}`)).status).toBe(
        400,
      )
    }
  })

  it("is for the owner of that clinic only", async () => {
    for (const who of [
      "doctor",
      "secretary",
      "accountant",
      "ownerB",
    ] as const) {
      expect((await fixture.request(who, `${path}?${RANGE}`)).status).toBe(403)
    }
    expect((await fixture.request(null, `${path}?${RANGE}`)).status).toBe(401)
    const other = `/v1/clinics/${B.clinic}/numbers?${RANGE}`
    const res = await fixture.request("ownerB", other)
    const { data } = (await res.json()) as { data: ClinicNumbers }
    expect(data.revenue.collectedPiastres).toBe(0)
    expect(data.attendance.attended).toBe(0)
    expect(data.newPatients).toBe(0)
    const foreignBranch = await fixture.request(
      "ownerB",
      `${other}&branchId=${A.branch}`,
    )
    expect(foreignBranch.status).toBe(404)
  })
})
