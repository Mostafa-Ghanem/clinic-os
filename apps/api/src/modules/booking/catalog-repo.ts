import { branches, clinics } from "@clinic-os/db/schema/locations"
import { serviceProviders, services } from "@clinic-os/db/schema/services"
import { memberships, providers } from "@clinic-os/db/schema/staff"
import type { PublicClinic } from "@clinic-os/shared/booking"
import { and, asc, eq, inArray, isNull } from "drizzle-orm"
import { AppError } from "../../lib/http.ts"
import type { PublishedClinicContext } from "./scope.ts"

const eligibleRoles = ["owner", "doctor"] as const

export async function publicCatalog(
  scope: PublishedClinicContext,
): Promise<PublicClinic> {
  const [clinic] = await scope.orm
    .select({
      name: clinics.name,
      slug: clinics.slug,
      logoUrl: clinics.logoUrl,
      publicBio: clinics.publicBio,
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
  if (clinic === undefined) throw new AppError("NOT_FOUND")

  const branchRows = await scope.orm
    .select({ id: branches.id, name: branches.name })
    .from(branches)
    .where(
      and(eq(branches.clinicId, scope.clinicId), isNull(branches.deletedAt)),
    )
    .orderBy(asc(branches.id))
  const providerRows = await scope.orm
    .select({ id: providers.id, name: providers.displayName })
    .from(providers)
    .innerJoin(
      memberships,
      and(
        eq(memberships.clinicId, providers.clinicId),
        eq(memberships.userId, providers.userId),
        eq(memberships.active, true),
        isNull(memberships.deletedAt),
        inArray(memberships.role, eligibleRoles),
      ),
    )
    .where(
      and(eq(providers.clinicId, scope.clinicId), isNull(providers.deletedAt)),
    )
    .orderBy(asc(providers.id))
  const serviceRows = await scope.orm
    .select({
      id: services.id,
      nameAr: services.nameAr,
      nameEn: services.nameEn,
      durationMin: services.durationMin,
      pricePiastres: services.pricePiastres,
    })
    .from(services)
    .where(
      and(
        eq(services.clinicId, scope.clinicId),
        eq(services.onlineVisible, true),
        isNull(services.deletedAt),
      ),
    )
    .orderBy(asc(services.id))
  const assignments = await scope.orm
    .select({
      serviceId: serviceProviders.serviceId,
      providerId: serviceProviders.providerId,
    })
    .from(serviceProviders)
    .where(
      and(
        eq(serviceProviders.clinicId, scope.clinicId),
        isNull(serviceProviders.deletedAt),
      ),
    )
  const eligibleIds = providerRows.map((row) => row.id)

  return {
    ...clinic,
    branches: branchRows,
    providers: providerRows,
    services: serviceRows.map((service) => {
      const assigned = assignments.filter((row) => row.serviceId === service.id)
      return {
        ...service,
        providerIds:
          assigned.length === 0
            ? eligibleIds
            : eligibleIds.filter((id) =>
                assigned.some((row) => row.providerId === id),
              ),
      }
    }),
  }
}

export async function requireOnlineService(
  scope: PublishedClinicContext,
  serviceId: string,
): Promise<void> {
  const [service] = await scope.orm
    .select({ id: services.id })
    .from(services)
    .where(
      and(
        eq(services.clinicId, scope.clinicId),
        eq(services.id, serviceId),
        eq(services.onlineVisible, true),
        isNull(services.deletedAt),
      ),
    )
    .limit(1)
  if (service === undefined) throw new AppError("NOT_FOUND")
}
