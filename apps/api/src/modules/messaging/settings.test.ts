import { clinics } from "@clinic-os/db/schema/locations"
import { messageTemplates } from "@clinic-os/db/schema/message-templates"
import { memberships, users } from "@clinic-os/db/schema/staff"
import { createTestDatabase, type TestDatabase } from "@clinic-os/db/test"
import type { BookingSettingsUpdate } from "@clinic-os/shared/booking-settings"
import { and, eq, isNull } from "drizzle-orm"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { withTenant } from "../../lib/tenancy.ts"
import { createSettingsService } from "./settings-service.ts"

const A = "018f0f0f-0000-7000-8000-00000000c001"
const B = "018f0f0f-0000-7000-8000-00000000d001"
const UA = "018f0f0f-0000-7000-8000-00000000c101"
const UB = "018f0f0f-0000-7000-8000-00000000d101"
const settings: BookingSettingsUpdate = {
  published: true,
  publicBio: null,
  bookingMode: "instant",
  depositPiastres: 0,
  remindersEnabled: false,
  reminderChannel: "chat",
  smsFallback: false,
  templates: [
    {
      kind: "booking_confirmation",
      locale: "ar",
      body: "Ù…ÙˆØ¹Ø¯ {{clinicName}}",
      variables: ["clinicName"],
    },
  ],
}

describe("owner booking settings service", () => {
  let db: TestDatabase
  beforeAll(async () => {
    db = await createTestDatabase()
    await db.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      await tx.orm.insert(users).values([
        { id: UA, name: "Ø£", email: "settings-a@example.test" },
        { id: UB, name: "Ø¨", email: "settings-b@example.test" },
      ])
    })
    for (const [clinicId, userId, slug] of [
      [A, UA, "settings-a"],
      [B, UB, "settings-b"],
    ] as const) {
      await db.database.transaction(async (tx) => {
        await tx.setRole("clinic_app")
        await tx.setLocal("app.clinic_id", clinicId)
        await tx.orm
          .insert(clinics)
          .values({ id: clinicId, name: "Ø¹ÙŠØ§Ø¯Ø© ØªØ¬Ø±ÙŠØ¨ÙŠØ©", slug })
        await tx.orm.insert(memberships).values({
          id:
            userId === UA
              ? "018f0f0f-0000-7000-8000-00000000c201"
              : "018f0f0f-0000-7000-8000-00000000d201",
          clinicId,
          userId,
          role: "owner",
        })
      })
    }
  })
  afterAll(async () => {
    await db?.close()
  })
  it("replaces templates for only the scoped clinic and leaves no-op timestamps unchanged", async () => {
    const service = createSettingsService({
      clock: () => new Date("2026-12-23T10:00:00Z"),
      newId: (() => {
        let n = 10
        return () =>
          `018f0f0f-0000-7000-8000-00000000c${String(++n).padStart(3, "0")}`
      })(),
    })
    const saved = await withTenant(db.database, A, UA, (scope) =>
      service.put(scope, settings),
    )
    expect(saved.slug).toBe("settings-a")
    const updatedAt = await db.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", A)
      return (
        await tx.orm
          .select({ updatedAt: clinics.updatedAt })
          .from(clinics)
          .where(eq(clinics.id, A))
      )[0]?.updatedAt
    })
    await withTenant(db.database, A, UA, (scope) =>
      service.put(scope, settings),
    )
    const after = await db.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", A)
      return (
        await tx.orm
          .select({ updatedAt: clinics.updatedAt })
          .from(clinics)
          .where(eq(clinics.id, A))
      )[0]?.updatedAt
    })
    expect(after).toBe(updatedAt)
    const other = await db.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", B)
      return tx.orm
        .select()
        .from(messageTemplates)
        .where(
          and(
            eq(messageTemplates.clinicId, B),
            isNull(messageTemplates.deletedAt),
          ),
        )
    })
    expect(other).toHaveLength(0)
  })
})
