import { bookingPhoneMatches } from "@clinic-os/db/schema/booking-phone-matches"
import { clinics } from "@clinic-os/db/schema/locations"
import { patients } from "@clinic-os/db/schema/patients"
import { reminderPreferences } from "@clinic-os/db/schema/reminder-preferences"
import { normalizePatientName } from "@clinic-os/shared/patients"
import { and, eq, isNull, ne } from "drizzle-orm"
import type { PublishedClinicContext } from "./scope.ts"

export async function bookingPolicy(scope: PublishedClinicContext) {
  const [row] = await scope.orm
    .select({
      bookingMode: clinics.bookingMode,
      depositPiastres: clinics.depositPiastres,
    })
    .from(clinics)
    .where(
      and(
        eq(clinics.id, scope.clinicId),
        eq(clinics.published, true),
        isNull(clinics.deletedAt),
      ),
    )
    .limit(1)
  return row
}

export async function insertOnlinePatient(
  scope: PublishedClinicContext,
  input: {
    id: string
    fullName: string
    phoneE164: string
    now: string
  },
): Promise<void> {
  await scope.orm.insert(patients).values({
    id: input.id,
    clinicId: scope.clinicId,
    fullName: input.fullName,
    fullNameNormalized: normalizePatientName(input.fullName),
    sex: "unknown",
    phoneE164: input.phoneE164,
    createdAt: input.now,
    updatedAt: input.now,
  })
}

export async function flagPhoneMatches(
  scope: PublishedClinicContext,
  input: {
    appointmentId: string
    newPatientId: string
    phoneE164: string
    now: string
    newId: () => string
  },
): Promise<number> {
  const existing = await scope.orm
    .select({ id: patients.id })
    .from(patients)
    .where(
      and(
        eq(patients.clinicId, scope.clinicId),
        eq(patients.phoneE164, input.phoneE164),
        ne(patients.id, input.newPatientId),
        isNull(patients.deletedAt),
      ),
    )
    .limit(20)
  for (const row of existing) {
    await scope.orm
      .insert(bookingPhoneMatches)
      .values({
        id: input.newId(),
        clinicId: scope.clinicId,
        appointmentId: input.appointmentId,
        newPatientId: input.newPatientId,
        matchedPatientId: row.id,
        status: "pending",
        createdAt: input.now,
        updatedAt: input.now,
      })
      .onConflictDoNothing({
        target: [
          bookingPhoneMatches.clinicId,
          bookingPhoneMatches.appointmentId,
          bookingPhoneMatches.matchedPatientId,
        ],
      })
  }
  return existing.length
}

export async function recordReminderPreference(
  scope: PublishedClinicContext,
  input: {
    id: string
    phoneE164: string
    optedIn: boolean
    now: string
  },
): Promise<void> {
  await scope.orm
    .insert(reminderPreferences)
    .values({
      id: input.id,
      clinicId: scope.clinicId,
      phoneE164: input.phoneE164,
      optedIn: input.optedIn,
      stoppedAt: null,
      createdAt: input.now,
      updatedAt: input.now,
    })
    .onConflictDoUpdate({
      target: [reminderPreferences.clinicId, reminderPreferences.phoneE164],
      set: {
        optedIn: input.optedIn,
        stoppedAt: null,
        updatedAt: input.now,
        deletedAt: null,
      },
    })
}

export async function stopOnlineReminders(
  scope: PublishedClinicContext,
  patientId: string,
  now: string,
): Promise<void> {
  const [patient] = await scope.orm
    .select({ phoneE164: patients.phoneE164 })
    .from(patients)
    .where(
      and(
        eq(patients.clinicId, scope.clinicId),
        eq(patients.id, patientId),
        isNull(patients.deletedAt),
      ),
    )
    .limit(1)
  if (!patient?.phoneE164)
    throw new Error("Online booking patient phone missing")
  await scope.orm
    .update(reminderPreferences)
    .set({ optedIn: false, stoppedAt: now, updatedAt: now })
    .where(
      and(
        eq(reminderPreferences.clinicId, scope.clinicId),
        eq(reminderPreferences.phoneE164, patient.phoneE164),
      ),
    )
}
