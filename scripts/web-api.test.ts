import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { createApp } from "../apps/api/src/app.ts"
import { patientPhone } from "../apps/web/src/features/booking/confirm.tsx"
import {
  emptyPickerSelection,
  getPublicSlots,
} from "../apps/web/src/features/booking/picker.tsx"
import { branches, clinics } from "../packages/db/src/schema/locations.ts"
import {
  createTestDatabase,
  type TestDatabase,
} from "../packages/db/test/database.ts"

const id = (n: number) =>
  `018f2f0f-0000-7000-8000-${String(n).padStart(12, "0")}`

describe("public booking against the real API", () => {
  let db: TestDatabase

  beforeAll(async () => {
    db = await createTestDatabase()
    await db.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", id(1))
      await tx.orm.insert(clinics).values({
        id: id(1),
        name: "عيادة تجريبية",
        slug: "synthetic-clinic",
        published: true,
      })
      await tx.orm
        .insert(branches)
        .values({ id: id(2), clinicId: id(1), name: "فرع تجريبي" })
    })
  })

  afterAll(async () => {
    vi.unstubAllGlobals()
    await db.close()
  })

  it("asks for times with the picker's own selection", async () => {
    const app = createApp({
      logger: () => {},
      booking: {
        database: db.database,
        secret: "synthetic-booking-limit-secret-32-chars!",
        otpSecret: Buffer.from("synthetic-booking-otp-secret-32-chars!!!"),
      },
    })
    vi.stubGlobal("fetch", async (path: string, init?: RequestInit) =>
      app.request(path, init),
    )
    const selection = {
      ...emptyPickerSelection("synthetic-clinic"),
      branchId: id(2),
      providerId: id(3),
      serviceId: id(4),
    }
    // Unknown provider and service: the server must still receive and answer.
    await expect(
      getPublicSlots("synthetic-clinic", selection),
    ).rejects.toMatchObject({ status: 404 })
  })

  it("accepts an Egyptian mobile as patients type it", () => {
    for (const text of ["01012345678", "٠١٠١٢٣٤٥٦٧٨", "+201012345678"]) {
      expect(patientPhone(text).data?.phoneE164).toBe("+201012345678")
    }
    expect(patientPhone("12345").success).toBe(false)
  })
})
