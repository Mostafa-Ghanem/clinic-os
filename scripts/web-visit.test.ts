import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { createApp } from "../apps/api/src/app.ts"
import { withTenant } from "../apps/api/src/lib/tenancy.ts"
import { insertAppointment } from "../apps/api/src/modules/appointments/repo.ts"
import { findWaitingRows } from "../apps/api/src/modules/waiting-room/repo.ts"
import { getStaffSession } from "../apps/web/src/clinic-session.tsx"
import {
  addExpense,
  closeCashbox,
  openCashbox,
} from "../apps/web/src/features/cashbox/page.tsx"
import {
  getAppointment,
  getAppointmentOptions,
  patchAppointment,
} from "../apps/web/src/features/scheduling/doctor-day.tsx"
import { createService } from "../apps/web/src/features/services/api.ts"
import { startVisit } from "../apps/web/src/features/visits/appointment.tsx"
import {
  createTestDatabase,
  type TestDatabase,
} from "../packages/db/test/database.ts"
import { cairoDate, cairoDayBounds } from "../packages/shared/src/free-slots.ts"

const ORIGIN = "http://127.0.0.1:5999"
const TOKEN = "synthetic-visit-bootstrap-token-32-chars"

// The web client's own requests, sent to the real API with an owner's cookie.
describe("a clinic day against the real API", () => {
  let db: TestDatabase
  let clinicId = ""
  let userId = ""
  let patientId = ""
  let providerId = ""
  let branchId = ""
  let serviceId = ""

  beforeAll(async () => {
    db = await createTestDatabase()
    const app = createApp({
      logger: () => {},
      auth: {
        database: db.database,
        config: {
          trustedOrigin: ORIGIN,
          secret: "synthetic-visit-auth-secret-32-chars!!!!",
          bootstrapToken: TOKEN,
        },
      },
      services: {
        database: db.database,
        config: {
          trustedOrigin: ORIGIN,
          secret: "synthetic-visit-auth-secret-32-chars!!!!",
        },
      },
    })
    const owner = {
      email: "owner@example.test",
      password: "synthetic-visit-pass-1",
    }
    let cookie = ""
    const post = (path: string, body: unknown) =>
      app.request(path, {
        method: "POST",
        headers: {
          Origin: ORIGIN,
          Cookie: cookie,
          "Content-Type": "application/json",
          "x-clinic-bootstrap": TOKEN,
        },
        body: JSON.stringify(body),
      })
    await post("/v1/auth/register-owner", {
      ...owner,
      name: "Synthetic Owner",
      clinicName: "Synthetic Clinic",
      clinicSlug: "synthetic-visit",
    })
    cookie = (await post("/v1/auth/sign-in", owner)).headers
      .getSetCookie()
      .map((value) => value.split(";")[0])
      .join("; ")
    vi.stubGlobal("fetch", async (path: string, init: RequestInit = {}) => {
      const headers = new Headers(init.headers)
      headers.set("Cookie", cookie)
      headers.set("Origin", ORIGIN)
      return app.request(path, { ...init, headers })
    })
    const session = await getStaffSession()
    clinicId = session?.clinicIds[0] ?? ""
    userId = session?.userId ?? ""
    const options = (await getAppointmentOptions(clinicId)).data
    providerId = options.providers[0]?.id ?? ""
    branchId = options.branches[0]?.id ?? ""
    serviceId = (
      await createService(clinicId, {
        nameAr: "كشف تجريبي",
        nameEn: null,
        kind: "consultation",
        durationMin: 30,
        pricePiastres: 10_000,
        onlineVisible: false,
      })
    ).id
    const created = await post(`/v1/clinics/${clinicId}/patients`, {
      fullName: "مريض تجريبي",
      sex: "unknown",
    })
    patientId = ((await created.json()) as { data: { id: string } }).data.id
  })

  afterAll(async () => {
    vi.unstubAllGlobals()
    await db.close()
  })

  it("ties the visit to the arrived patient, who leaves the queue when it ends", async () => {
    const appointmentId = "018f2f0f-0000-7000-8000-0000000000a1"
    const startsAt = new Date(Math.floor(Date.now() / 60_000) * 60_000)
    const at = startsAt.toISOString()
    await withTenant(db.database, clinicId, userId, async (scope) => {
      await insertAppointment(scope, {
        id: appointmentId,
        patientId,
        providerId,
        branchId,
        serviceId,
        roomId: null,
        startsAt: at,
        endsAt: new Date(startsAt.getTime() + 30 * 60_000).toISOString(),
        status: "booked",
        source: "walk_in",
        bookingCode: "ABCD0123EF45",
        notes: null,
        createdAt: at,
        updatedAt: at,
      })
    })
    const move = (status: "arrived" | "done") =>
      patchAppointment(clinicId, appointmentId, {
        action: "transition",
        status,
      })
    const waiting = async () => {
      const rows = await withTenant(db.database, clinicId, userId, (scope) =>
        findWaitingRows(scope, branchId, cairoDayBounds(cairoDate(at))),
      )
      return rows.map((row) => row.status)
    }
    await move("arrived")
    expect(await waiting()).toEqual(["arrived"])

    const visit = await startVisit(clinicId, patientId, providerId)
    expect(visit.appointmentId).toBe(appointmentId)
    expect((await getAppointment(clinicId, appointmentId)).status).toBe(
      "in_room",
    )
    // A second visit the same day is a separate one, not a duplicate link.
    const second = await startVisit(clinicId, patientId, providerId)
    expect(second.appointmentId).toBeNull()

    await move("done")
    expect(await waiting()).toEqual([])
  })

  it("records an expense and counts it when the drawer closes", async () => {
    const drawer = await openCashbox(clinicId, branchId, 50_000)
    // The same object the cash drawer page hands over, extra key included.
    const variables = {
      cashboxId: drawer.id,
      category: "transport" as const,
      amountPiastres: 3_000,
      note: "تجربة",
      requestKey: "018f2f0f-0000-4000-8000-0000000000b1",
    }
    const expense = await addExpense(clinicId, variables.cashboxId, variables)
    expect(expense.amountPiastres).toBe(3_000)
    const closed = await closeCashbox(clinicId, drawer.id, 46_000)
    expect(closed.expectedPiastres).toBe(47_000)
    expect(closed.countedPiastres).toBe(46_000)
  })
})
