import type { Database } from "@clinic-os/db/db"
import { clinics } from "@clinic-os/db/schema/locations"
import { type Id, idSchema } from "@clinic-os/shared/base"
import {
  type PublicClinicSlug,
  publicClinicSlugSchema,
} from "@clinic-os/shared/booking"
import { and, eq, isNull } from "drizzle-orm"
import type { PgRemoteDatabase } from "drizzle-orm/pg-proxy"
import { AppError, parseInput } from "../../lib/http.ts"

export interface PublishedClinicContext {
  clinicId: Id
  orm: PgRemoteDatabase
}

export async function lookupPublished(
  database: Database,
  slug: string,
): Promise<Id> {
  const clinicSlug = parseInput(publicClinicSlugSchema, slug, "clinicSlug")

  return database.transaction(async (tx) => {
    await tx.setRole("clinic_public")
    await tx.setLocal("app.clinic_slug", clinicSlug)

    const [clinic] = await tx.orm
      .select({ id: clinics.id })
      .from(clinics)
      .where(
        and(
          eq(clinics.slug, clinicSlug),
          eq(clinics.published, true),
          isNull(clinics.deletedAt),
        ),
      )
      .limit(1)

    if (!clinic) throw new AppError("NOT_FOUND")
    return idSchema.parse(clinic.id)
  })
}

export async function withPublished<Result>(
  database: Database,
  slug: string,
  run: (context: PublishedClinicContext) => Promise<Result>,
): Promise<Result> {
  const clinicSlug: PublicClinicSlug = parseInput(
    publicClinicSlugSchema,
    slug,
    "clinicSlug",
  )
  const clinicId = await lookupPublished(database, clinicSlug)

  return database.transaction(async (tx) => {
    await tx.setRole("clinic_app")
    await tx.setLocal("app.clinic_id", clinicId)

    const [clinic] = await tx.orm
      .select({ id: clinics.id })
      .from(clinics)
      .where(
        and(
          eq(clinics.id, clinicId),
          eq(clinics.slug, clinicSlug),
          eq(clinics.published, true),
          isNull(clinics.deletedAt),
        ),
      )
      .limit(1)
      .for("share")

    if (!clinic) throw new AppError("NOT_FOUND")
    return run({ clinicId, orm: tx.orm })
  })
}
