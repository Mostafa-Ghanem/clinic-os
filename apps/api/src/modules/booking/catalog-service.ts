import {
  type PublicSlotsQuery,
  type PublicSlotsResponse,
  publicClinicSchema,
} from "@clinic-os/shared/booking"
import { freeSlots } from "@clinic-os/shared/free-slots"
import { AppError } from "../../lib/http.ts"
import { slotInputs } from "../appointments/repo.ts"
import { publicCatalog, requireOnlineService } from "./catalog-repo.ts"
import type { PublishedClinicContext } from "./scope.ts"

export const getPublicCatalog = async (scope: PublishedClinicContext) =>
  publicClinicSchema.parse(await publicCatalog(scope))

export async function getPublicSlots(
  scope: PublishedClinicContext,
  query: PublicSlotsQuery,
  now: string,
): Promise<PublicSlotsResponse> {
  await requireOnlineService(scope, query.serviceId)
  const inputs = await slotInputs(scope, query, {
    lockProvider: false,
    providerPath: "query.providerId",
  })
  return { available: freeSlots({ ...inputs, now }) }
}

export async function lockAndRequirePublicSlot(
  scope: PublishedClinicContext,
  query: PublicSlotsQuery,
  startsAt: string,
  now: string,
) {
  const inputs = await slotInputs(scope, query, { lockProvider: true })
  await requireOnlineService(scope, query.serviceId)
  const slot = freeSlots({ ...inputs, now }).find(
    (item) => item.startsAt === startsAt,
  )
  if (slot === undefined) throw new AppError("CONFLICT")
  return slot
}
