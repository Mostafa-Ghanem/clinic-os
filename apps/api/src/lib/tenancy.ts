import type { Database } from "@clinic-os/db/db"
import { clinics } from "@clinic-os/db/schema/locations"
import { type MembershipRole, memberships } from "@clinic-os/db/schema/staff"
import { type Id, idSchema } from "@clinic-os/shared/base"
import { and, asc, eq, isNull } from "drizzle-orm"
import type { PgRemoteDatabase } from "drizzle-orm/pg-proxy"
import { AppError, parseInput } from "./http.ts"

export interface TenantContext {
  clinicId: Id
  userId: Id
  role: MembershipRole
  orm: PgRemoteDatabase
}

export interface DiscoveredMembership {
  clinicId: Id
  role: MembershipRole
}

function assertSessionUserId(userId: string): Id {
  const parsed = idSchema.safeParse(userId)
  if (!parsed.success) {
    throw new AppError("UNAUTHENTICATED")
  }
  return parsed.data
}

export async function withTenant<Result>(
  database: Database,
  clinicId: string,
  userId: string,
  run: (context: TenantContext) => Promise<Result>,
): Promise<Result> {
  const validClinicId = parseInput(idSchema, clinicId, "clinicId")
  const validUserId = assertSessionUserId(userId)

  return database.transaction(async (tx) => {
    await tx.setRole("clinic_app")
    await tx.setLocal("app.clinic_id", validClinicId)

    const [membership] = await tx.orm
      .select({
        role: memberships.role,
      })
      .from(memberships)
      .innerJoin(clinics, eq(clinics.id, memberships.clinicId))
      .where(
        and(
          eq(memberships.clinicId, validClinicId),
          eq(memberships.userId, validUserId),
          eq(memberships.active, true),
          isNull(memberships.deletedAt),
          isNull(clinics.deletedAt),
        ),
      )
      .limit(1)
      .for("share")

    if (!membership) {
      throw new AppError("FORBIDDEN")
    }

    return run({
      clinicId: validClinicId,
      userId: validUserId,
      role: membership.role,
      orm: tx.orm,
    })
  })
}

export async function discoverMemberships(
  database: Database,
  userId: string,
): Promise<DiscoveredMembership[]> {
  const validUserId = assertSessionUserId(userId)

  return database.transaction(async (tx) => {
    await tx.setRole("clinic_app")
    await tx.setLocal("app.user_id", validUserId)

    return tx.orm
      .select({
        clinicId: memberships.clinicId,
        role: memberships.role,
      })
      .from(memberships)
      .where(
        and(
          eq(memberships.userId, validUserId),
          eq(memberships.active, true),
          isNull(memberships.deletedAt),
        ),
      )
      .orderBy(asc(memberships.clinicId))
  })
}
