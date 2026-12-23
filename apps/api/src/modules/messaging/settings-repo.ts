import { auditLog } from "@clinic-os/db/schema/audit"
import { clinics } from "@clinic-os/db/schema/locations"
import { messageTemplates } from "@clinic-os/db/schema/message-templates"
import type { BookingSettingsUpdate } from "@clinic-os/shared/booking-settings"
import { and, asc, eq, inArray, isNull } from "drizzle-orm"
import type { TenantContext } from "../../lib/tenancy.ts"

export async function readSettings(scope: TenantContext) {
  const [clinic] = await scope.orm
    .select()
    .from(clinics)
    .where(eq(clinics.id, scope.clinicId))
    .limit(1)
  if (!clinic) return undefined
  const templates = await scope.orm
    .select({
      kind: messageTemplates.kind,
      locale: messageTemplates.locale,
      body: messageTemplates.body,
      variables: messageTemplates.variables,
    })
    .from(messageTemplates)
    .where(
      and(
        eq(messageTemplates.clinicId, scope.clinicId),
        isNull(messageTemplates.deletedAt),
      ),
    )
    .orderBy(asc(messageTemplates.kind), asc(messageTemplates.locale))
  return {
    published: clinic.published,
    publicBio: clinic.publicBio,
    bookingMode: clinic.bookingMode,
    depositPiastres: clinic.depositPiastres,
    remindersEnabled: clinic.remindersEnabled,
    reminderChannel: clinic.reminderChannel,
    smsFallback: clinic.smsFallback,
    slug: clinic.slug,
    depositCapability: false,
    templates,
  }
}

export async function replaceSettings(
  scope: TenantContext,
  input: BookingSettingsUpdate,
  now: string,
  newId: () => string,
) {
  const [clinic] = await scope.orm
    .select({
      id: clinics.id,
      published: clinics.published,
      publicBio: clinics.publicBio,
      bookingMode: clinics.bookingMode,
      depositPiastres: clinics.depositPiastres,
      remindersEnabled: clinics.remindersEnabled,
      reminderChannel: clinics.reminderChannel,
      smsFallback: clinics.smsFallback,
    })
    .from(clinics)
    .where(eq(clinics.id, scope.clinicId))
    .for("update")
  if (!clinic) return undefined
  if (input.depositPiastres > 0) throw new Error("deposit_capability_disabled")
  const current = await readSettings(scope)
  if (!current) return undefined
  const changed = [
    "published",
    "publicBio",
    "bookingMode",
    "depositPiastres",
    "remindersEnabled",
    "reminderChannel",
    "smsFallback",
  ].filter(
    (key) =>
      JSON.stringify(clinic[key as keyof typeof clinic]) !==
      JSON.stringify(input[key as keyof BookingSettingsUpdate]),
  )
  const desired = new Set(
    input.templates.map((template) => `${template.kind}:${template.locale}`),
  )
  const existing = await scope.orm
    .select()
    .from(messageTemplates)
    .where(
      and(
        eq(messageTemplates.clinicId, scope.clinicId),
        isNull(messageTemplates.deletedAt),
      ),
    )
    .for("update")
  const removed = existing
    .filter((row) => !desired.has(`${row.kind}:${row.locale}`))
    .map((row) => row.id)
  if (removed.length)
    await scope.orm
      .update(messageTemplates)
      .set({ deletedAt: now, updatedAt: now })
      .where(
        and(
          eq(messageTemplates.clinicId, scope.clinicId),
          inArray(messageTemplates.id, removed),
        ),
      )
  for (const template of input.templates) {
    const prior = existing.find(
      (row) => row.kind === template.kind && row.locale === template.locale,
    )
    if (prior) {
      if (
        prior.body !== template.body ||
        JSON.stringify(prior.variables) !== JSON.stringify(template.variables)
      )
        await scope.orm
          .update(messageTemplates)
          .set({
            body: template.body,
            variables: [...template.variables],
            updatedAt: now,
          })
          .where(eq(messageTemplates.id, prior.id))
    } else {
      await scope.orm.insert(messageTemplates).values({
        id: newId(),
        clinicId: scope.clinicId,
        kind: template.kind,
        locale: template.locale,
        body: template.body,
        variables: [...template.variables],
        createdAt: now,
        updatedAt: now,
      })
    }
  }
  if (changed.length) {
    await scope.orm
      .update(clinics)
      .set({
        published: input.published,
        publicBio: input.publicBio,
        bookingMode: input.bookingMode,
        depositPiastres: input.depositPiastres,
        remindersEnabled: input.remindersEnabled,
        reminderChannel: input.reminderChannel,
        smsFallback: input.smsFallback,
        updatedAt: now,
      })
      .where(eq(clinics.id, scope.clinicId))
    await scope.orm.insert(auditLog).values({
      id: newId(),
      clinicId: scope.clinicId,
      actorId: scope.userId,
      entity: "clinic",
      entityId: scope.clinicId,
      action: "update",
      diffJson: { fields: changed.sort() },
      createdAt: now,
    })
  }
  return readSettings(scope)
}
