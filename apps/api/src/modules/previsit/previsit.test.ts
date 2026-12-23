import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"
import { registerAuditHistoryRoutes } from "../audit-history/routes.ts"
import {
  A,
  at,
  B,
  config,
  createFixture,
  type Fixture,
} from "../patient-links/fixture.ts"
import { registerPrevisitRoutes } from "./routes.ts"

let fixture: Fixture
let nowMs = Date.now()

const staff = `/v1/clinics/${A.clinic}`
const formPath = `${staff}/appointments/${A.appointment}/previsit-form`
const answers = {
  details: {
    fullName: "مريض تجريبي معدل",
    address: "عنوان تجريبي",
    sex: "female",
  },
  medical: { complaint: "شكوى تجريبية", allergies: "حساسية تجريبية" },
}

async function issue(): Promise<{ id: string; token: string }> {
  const res = await fixture.request("secretary", formPath, {})
  expect(res.status).toBe(201)
  return ((await res.json()) as { data: { id: string; token: string } }).data
}

const submit = (token: string) =>
  fixture.request(null, "/v1/public/previsit", { token, answers })

async function patientRow() {
  const result = await fixture.db.admin.query<{
    full_name: string
    address: string | null
    sex: string
  }>("SELECT full_name, address, sex FROM patients WHERE id = $1", [A.patient])
  return result.rows[0]
}

beforeAll(async () => {
  fixture = await createFixture((app, db) => {
    registerPrevisitRoutes(app, {
      database: db.database,
      config,
      clock: () => new Date(nowMs),
    })
    registerAuditHistoryRoutes(app, { database: db.database, config })
  })
})

beforeEach(async () => {
  // Each test starts with a fresh quota window and no open form.
  await fixture.db.admin.query("DELETE FROM sign_in_limits")
  await fixture.db.admin.query("DELETE FROM previsit_forms")
  nowMs = Date.now()
})

afterAll(async () => {
  await fixture?.db.close()
})

describe("pre-visit form", () => {
  it("changes the patient file only after staff accept selected fields", async () => {
    const link = await issue()
    const view = await fixture.request(null, "/v1/public/previsit/view", {
      token: link.token,
    })
    expect(view.status).toBe(200)
    expect(JSON.stringify(await view.json())).not.toContain("مريض")

    expect((await submit(link.token)).status).toBe(200)
    expect((await patientRow())?.full_name).toBe("مريض تجريبي أ")
    // Single use: the same link cannot submit or view again.
    expect((await submit(link.token)).status).toBe(400)

    const queue = await fixture.request("secretary", `${staff}/previsit-forms`)
    const queueText = JSON.stringify(await queue.json())
    expect(queueText).toContain(link.id)
    expect(queueText).not.toContain("شكوى")

    const review = await fixture.request(
      "secretary",
      `${staff}/previsit-forms/${link.id}/review`,
      { decision: "accept", fields: ["fullName", "address"] },
    )
    expect(review.status).toBe(200)
    expect(await patientRow()).toEqual({
      full_name: "مريض تجريبي معدل",
      address: "عنوان تجريبي",
      sex: "unknown",
    })
    const again = await fixture.request(
      "secretary",
      `${staff}/previsit-forms/${link.id}/review`,
      { decision: "reject" },
    )
    expect(again.status).toBe(409)

    const history = await fixture.request(
      "owner",
      `${staff}/audit?entity=previsit_form`,
    )
    expect(history.status).toBe(200)
    expect(await history.text()).not.toContain("شكوى")
  })

  it("shows medical text only to medical readers and audits the read", async () => {
    const link = await issue()
    await submit(link.token)
    const views = async () =>
      (
        await fixture.db.admin.query(
          "SELECT 1 FROM audit_log WHERE entity = 'medical_file_view' AND diff_json->>'source' = 'previsit_form'",
        )
      ).rows.length

    const before = await views()
    const asSecretary = await fixture.request("secretary", formPath)
    expect(asSecretary.status).toBe(200)
    expect(
      ((await asSecretary.json()) as { data: { medical: unknown } }).data
        .medical,
    ).toBeNull()
    expect(await views()).toBe(before)

    const asDoctor = await fixture.request("doctor", formPath)
    expect(
      ((await asDoctor.json()) as { data: { medical: unknown } }).data.medical,
    ).toEqual(answers.medical)
    expect(await views()).toBe(before + 1)
  })

  it("expires, revokes on reissue and enforces permissions", async () => {
    const first = await issue()
    const second = await issue()
    expect((await submit(first.token)).status).toBe(400)

    nowMs = Date.parse(at("09:00"))
    expect((await submit(second.token)).status).toBe(400)

    for (const who of ["accountant", "doctor"] as const) {
      expect((await fixture.request(who, formPath, {})).status).toBe(403)
    }
    expect((await fixture.request("accountant", formPath)).status).toBe(403)
    expect((await fixture.request(null, formPath, {})).status).toBe(401)
  })

  it("keeps clinics apart", async () => {
    const link = await issue()
    await submit(link.token)
    // A link re-pointed at another clinic matches nothing there.
    const moved = `${B.clinic}.${link.token.split(".")[1]}`
    expect((await submit(moved)).status).toBe(400)

    const own = `/v1/clinics/${B.clinic}`
    const list = await fixture.request("ownerB", `${own}/previsit-forms`)
    expect(((await list.json()) as { total: number }).total).toBe(0)
    for (const res of [
      await fixture.request(
        "ownerB",
        `${own}/appointments/${A.appointment}/previsit-form`,
      ),
      await fixture.request(
        "ownerB",
        `${own}/appointments/${A.appointment}/previsit-form`,
        {},
      ),
      await fixture.request(
        "ownerB",
        `${own}/previsit-forms/${link.id}/review`,
        { decision: "reject" },
      ),
    ]) {
      expect(res.status).toBe(404)
    }
    expect((await fixture.request("ownerB", formPath)).status).toBe(403)
  })

  it("caps the body and limits public traffic", async () => {
    const big = await fixture.request(null, "/v1/public/previsit", {
      token: "x".repeat(17 * 1024),
    })
    expect(big.status).toBe(400)
    let status = 0
    for (let i = 0; i < 31 && status !== 429; i += 1) {
      status = (
        await fixture.request(null, "/v1/public/previsit/view", {
          token: `${A.clinic}.${"a".repeat(43)}`,
        })
      ).status
    }
    expect(status).toBe(429)
  })
})
