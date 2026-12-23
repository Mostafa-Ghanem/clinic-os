import { appointmentEvents } from "@clinic-os/db/schema/appointment-records"
import { auditLog } from "@clinic-os/db/schema/audit"
import { branches, clinics } from "@clinic-os/db/schema/locations"
import { patients } from "@clinic-os/db/schema/patients"
import { appointments } from "@clinic-os/db/schema/scheduling"
import { services } from "@clinic-os/db/schema/services"
import { memberships, providers, users } from "@clinic-os/db/schema/staff"
import { createTestDatabase } from "@clinic-os/db/test"
import { eq } from "drizzle-orm"
import { expect, it } from "vitest"
import { appendSystemAudit, appendSystemEvent } from "./mutation-repo.ts"
import { insertAppointment } from "./repo.ts"

const id = (n: number) =>
  `018f0f0f-0000-7000-8000-${String(n).padStart(12, "0")}`
const at = "2026-02-03T08:00:00.000Z"

it("writes an online appointment and system audit without a staff actor", async () => {
  const db = await createTestDatabase()
  try {
    await db.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      await tx.orm.insert(users).values({
        id: id(2),
        name: "Synthetic Owner",
        email: "owner-system@example.test",
      })
    })
    await db.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", id(1))
      await tx.orm
        .insert(clinics)
        .values({ id: id(1), name: "عيادة اختبار", slug: "system-test" })
      await tx.orm
        .insert(memberships)
        .values({ id: id(3), clinicId: id(1), userId: id(2), role: "owner" })
      await tx.orm
        .insert(branches)
        .values({ id: id(4), clinicId: id(1), name: "فرع اختبار" })
      await tx.orm.insert(providers).values({
        id: id(5),
        clinicId: id(1),
        userId: id(2),
        displayName: "طبيب اختبار",
      })
      await tx.orm.insert(services).values({
        id: id(6),
        clinicId: id(1),
        nameAr: "خدمة اختبار",
        kind: "consultation",
        durationMin: 30,
        pricePiastres: 10000,
      })
      await tx.orm.insert(patients).values({
        id: id(7),
        clinicId: id(1),
        fullName: "مريض اختباري",
        fullNameNormalized: "مريض اختباري",
        sex: "unknown",
      })
    })
    await db.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", id(1))
      const scope = { clinicId: id(1), orm: tx.orm }
      const created = await insertAppointment(scope, {
        id: id(8),
        patientId: id(7),
        providerId: id(5),
        branchId: id(4),
        serviceId: id(6),
        roomId: null,
        startsAt: at,
        endsAt: "2026-02-03T08:30:00.000Z",
        status: "confirmed",
        source: "online",
        bookingCode: "SYS000000001",
        notes: null,
        createdAt: at,
        updatedAt: at,
      })
      expect(created).toMatchObject({ source: "online", status: "confirmed" })
      await appendSystemEvent(scope, {
        id: id(9),
        appointmentId: id(8),
        fromStatus: null,
        toStatus: "confirmed",
        at,
      })
      await appendSystemAudit(scope, {
        id: id(10),
        entityId: id(8),
        action: "create",
        diffJson: { source: "online" },
        createdAt: at,
      })
      const [event] = await tx.orm
        .select({ actorId: appointmentEvents.actorId })
        .from(appointmentEvents)
        .where(eq(appointmentEvents.id, id(9)))
      const [audit] = await tx.orm
        .select({ actorId: auditLog.actorId })
        .from(auditLog)
        .where(eq(auditLog.id, id(10)))
      const [appointment] = await tx.orm
        .select({ source: appointments.source })
        .from(appointments)
        .where(eq(appointments.id, id(8)))
      expect(event?.actorId).toBeNull()
      expect(audit?.actorId).toBeNull()
      expect(appointment?.source).toBe("online")
    })
  } finally {
    await db.close()
  }
})
