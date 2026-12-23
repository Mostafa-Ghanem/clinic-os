import type { Database } from "@clinic-os/db/db"
import { clinics } from "@clinic-os/db/schema/locations"
import { and, eq, isNull } from "drizzle-orm"
import { AppError } from "../../lib/http.ts"
import type { PublishedClinicContext } from "../booking/scope.ts"

export interface LinkClinicContext extends PublishedClinicContext {
  clinicName: string
}

// Scope for single-purpose patient links. The clinic id comes from the link and
// is only a candidate: nothing is readable without also matching the secret.
// An unknown clinic fails the same way as a bad link.
export async function withLinkClinic<Result>(
  database: Database,
  token: string,
  run: (context: LinkClinicContext) => Promise<Result>,
): Promise<Result> {
  const clinicId = token.slice(0, token.indexOf("."))
  return database.transaction(async (tx) => {
    await tx.setRole("clinic_app")
    await tx.setLocal("app.clinic_id", clinicId)
    const [clinic] = await tx.orm
      .select({ name: clinics.name })
      .from(clinics)
      .where(and(eq(clinics.id, clinicId), isNull(clinics.deletedAt)))
      .limit(1)
      .for("share")
    if (!clinic) throw new AppError("VALIDATION_ERROR")
    return run({ clinicId, clinicName: clinic.name, orm: tx.orm })
  })
}
