import type { Database } from "@clinic-os/db/db"
import type { Id, Instant } from "@clinic-os/shared/base"
import { cairoDate, freeSlots } from "@clinic-os/shared/free-slots"
import {
  type WaitlistCreate,
  type WaitlistQuery,
  type WaitlistRespond,
  waitlistEntrySchema,
} from "@clinic-os/shared/waitlist"
import { v7 as uuidv7 } from "uuid"
import { AppError } from "../../lib/http.ts"
import type { TenantContext } from "../../lib/tenancy.ts"
import {
  appendSystemAudit,
  appendSystemEvent,
} from "../appointments/mutation-repo.ts"
import { insertAppointment, slotInputs } from "../appointments/repo.ts"
import { generateBookingCode } from "../appointments/service.ts"
import type { BookingPorts } from "../booking/booking-service.ts"
import { getClinicDepositPiastres } from "../booking/deposit-repo.ts"
import { bookingPolicy } from "../booking/patient-repo.ts"
import { outboxRepository } from "../messaging/outbox-repo.ts"
import { reconcileAppointment } from "../messaging/outbox-service.ts"
import { preferencesRepository } from "../messaging/preferences-repo.ts"
import { scanRepository } from "../messaging/scan-repo.ts"
import { insertLinkAudit, toInstant } from "../patient-links/audit-repo.ts"
import {
  type LinkClinicContext,
  withLinkClinic,
} from "../patient-links/scope.ts"
import { offerFreedSlot, releaseOffer } from "./offers.ts"
import {
  closeOffer,
  findContactablePatient,
  findOffer,
  findPendingEntryOffer,
  insertEntry,
  latestOffers,
  listEntries,
  lockEntry,
  lockOffer,
  setEntryStatus,
} from "./repo.ts"
import { readWaitlistToken } from "./token.ts"

export interface WaitlistServiceDeps {
  readonly secret: string
  readonly clock?: () => Date
  readonly newId?: () => Id
  readonly bookingCode?: () => string
  // The same port online booking uses to request a deposit.
  readonly reserveDeposit?: BookingPorts["reserveDeposit"]
}

function causeChain(
  error: unknown,
): { code?: unknown; constraint?: unknown }[] {
  const chain: { code?: unknown; constraint?: unknown; cause?: unknown }[] = []
  let current: unknown = error
  while (typeof current === "object" && current !== null) {
    chain.push(current)
    current = (current as { cause?: unknown }).cause
  }
  return chain
}

export function createWaitlistService(deps: WaitlistServiceDeps) {
  const clock = deps.clock ?? (() => new Date())
  const newId = deps.newId ?? (() => uuidv7())
  const bookingCode = deps.bookingCode ?? generateBookingCode

  function parseToken(token: string) {
    const parsed = readWaitlistToken(deps.secret, token)
    if (parsed === undefined) throw new AppError("VALIDATION_ERROR")
    return parsed
  }

  async function reconcile(
    scope: LinkClinicContext,
    appointmentId: Id,
    now: Instant,
    newlyConfirmed: boolean,
  ): Promise<void> {
    const settings = await scanRepository.readClinicMessagingSettings(scope)
    if (settings === undefined) return
    await reconcileAppointment(
      scope,
      { appointmentId, now, settings, newlyConfirmed },
      {
        repository: outboxRepository,
        getPreference: preferencesRepository.read,
        newId,
      },
    )
  }

  // Returns null when the slot is gone, so that the closed offer is committed
  // before the caller reports the conflict.
  async function accept(scope: LinkClinicContext, offerId: Id) {
    const now = clock().toISOString()
    const found = await findOffer(scope, offerId)
    if (found === undefined) throw new AppError("VALIDATION_ERROR")
    const entry = await lockEntry(scope, found.entryId)
    const offer = await lockOffer(scope, offerId)
    if (entry === undefined || offer?.status !== "pending") {
      throw new AppError("VALIDATION_ERROR")
    }
    if (Date.parse(toInstant(offer.expiresAt)) <= Date.parse(now)) {
      await releaseOffer(scope, offer.id, "expired", now, newId)
      return null
    }
    const startsAt = toInstant(offer.startsAt)
    const inputs = await slotInputs(
      scope,
      {
        date: cairoDate(startsAt),
        branchId: entry.branchId,
        providerId: entry.providerId,
        serviceId: entry.serviceId,
      },
      { lockProvider: true },
    )
    const slot = freeSlots({ ...inputs, now }).find(
      (free) => free.startsAt === startsAt,
    )
    if (slot === undefined) {
      await releaseOffer(scope, offer.id, "unavailable", now, newId)
      return null
    }
    const policy = await bookingPolicy(scope)
    // Read without the publication filter: unpublishing must not waive it.
    const depositPiastres = (await getClinicDepositPiastres(scope)) ?? 0
    const status =
      policy?.bookingMode === "instant" && depositPiastres === 0
        ? ("confirmed" as const)
        : ("booked" as const)
    const appointmentId = newId()
    const code = bookingCode()
    await insertAppointment(scope, {
      id: appointmentId,
      patientId: entry.patientId,
      branchId: entry.branchId,
      providerId: entry.providerId,
      serviceId: entry.serviceId,
      roomId: null,
      startsAt: slot.startsAt,
      endsAt: slot.endsAt,
      status,
      source: "online",
      bookingCode: code,
      notes: null,
      createdAt: now,
      updatedAt: now,
    })
    if (depositPiastres > 0) {
      // Without a way to request it, nothing is booked.
      if (!deps.reserveDeposit) throw new AppError("INTERNAL_ERROR")
      await deps.reserveDeposit(scope, appointmentId, depositPiastres, now)
    }
    await appendSystemEvent(scope, {
      id: newId(),
      appointmentId,
      fromStatus: null,
      toStatus: status,
      at: now,
    })
    await appendSystemAudit(scope, {
      id: newId(),
      entityId: appointmentId,
      action: "create",
      diffJson: { source: "waitlist" },
      createdAt: now,
    })
    await closeOffer(scope, offer.id, "accepted", now, appointmentId)
    await setEntryStatus(scope, entry.id, "booked", now)
    await reconcile(scope, appointmentId, now, false)
    if (status === "confirmed") {
      await reconcile(scope, appointmentId, now, true)
    }
    return {
      outcome: "booked" as const,
      bookingCode: code,
      startsAt: slot.startsAt,
      status,
      depositStatus:
        depositPiastres > 0 ? ("pending" as const) : ("none" as const),
    }
  }

  return {
    async create(scope: TenantContext, input: WaitlistCreate) {
      const now = clock().toISOString()
      const today = cairoDate(now)
      if (input.dateTo < today) {
        throw new AppError("VALIDATION_ERROR", [
          { path: "body.dateTo", code: "invalid_value" },
        ])
      }
      const patient = await findContactablePatient(scope, input.patientId)
      if (patient === undefined) throw new AppError("NOT_FOUND")
      // Offers travel by message, so a phone number is required.
      if (patient.phoneE164 === null) {
        throw new AppError("VALIDATION_ERROR", [
          { path: "body.patientId", code: "invalid_value" },
        ])
      }
      let firstDay = input.dateFrom
      if (firstDay < today) firstDay = today
      // Rejects an unknown or inactive doctor, branch or service.
      await slotInputs(
        scope,
        {
          date: firstDay,
          branchId: input.branchId,
          providerId: input.providerId,
          serviceId: input.serviceId,
        },
        { lockProvider: false, providerPath: "body.providerId" },
      )
      const id = newId()
      try {
        await insertEntry(scope, {
          ...input,
          id,
          clinicId: scope.clinicId,
          createdBy: scope.userId,
          createdAt: now,
          updatedAt: now,
        })
      } catch (error) {
        if (causeChain(error).some((cause) => cause.code === "23505")) {
          throw new AppError("CONFLICT")
        }
        throw error
      }
      await insertLinkAudit(scope, {
        id: newId(),
        actorId: scope.userId,
        entity: "waitlist_entry",
        entityId: id,
        action: "create",
        diffJson: {},
        createdAt: now,
      })
      return { id }
    },

    async list(scope: TenantContext, query: WaitlistQuery) {
      const { rows, total } = await listEntries(
        scope,
        query.status,
        query.page,
        query.pageSize,
      )
      const offers = await latestOffers(
        scope,
        rows.map((row) => row.id),
      )
      const byEntry = new Map(offers.map((offer) => [offer.entryId, offer]))
      const data = rows.map((row) => {
        const offer = byEntry.get(row.id)
        return waitlistEntrySchema.parse({
          ...row,
          createdAt: toInstant(row.createdAt),
          offer:
            offer === undefined
              ? null
              : {
                  startsAt: toInstant(offer.startsAt),
                  expiresAt: toInstant(offer.expiresAt),
                  status: offer.status,
                  sendStatus: offer.sendStatus,
                },
        })
      })
      return { data, page: query.page, pageSize: query.pageSize, total }
    },

    async cancel(scope: TenantContext, entryId: Id): Promise<void> {
      const now = clock().toISOString()
      const entry = await lockEntry(scope, entryId)
      if (entry === undefined) throw new AppError("NOT_FOUND")
      if (entry.status !== "waiting" && entry.status !== "offered") {
        throw new AppError("CONFLICT")
      }
      const pending = await findPendingEntryOffer(scope, entryId)
      await setEntryStatus(scope, entryId, "cancelled", now)
      if (pending !== undefined) {
        await closeOffer(scope, pending.id, "withdrawn", now)
        await offerFreedSlot(scope, pending, now, newId)
      }
      await insertLinkAudit(scope, {
        id: newId(),
        actorId: scope.userId,
        entity: "waitlist_entry",
        entityId: entryId,
        action: "status_change",
        diffJson: { fromStatus: entry.status, toStatus: "cancelled" },
        createdAt: now,
      })
    },

    view(database: Database, token: string) {
      const { offerId } = parseToken(token)
      return withLinkClinic(database, token, async (scope) => {
        const offer = await findOffer(scope, offerId)
        if (
          offer?.status !== "pending" ||
          Date.parse(toInstant(offer.expiresAt)) <= clock().getTime()
        ) {
          throw new AppError("VALIDATION_ERROR")
        }
        return {
          clinicName: scope.clinicName,
          startsAt: toInstant(offer.startsAt),
          expiresAt: toInstant(offer.expiresAt),
        }
      })
    },

    async respond(database: Database, input: WaitlistRespond) {
      const { offerId } = parseToken(input.token)
      let result: Awaited<ReturnType<typeof accept>> | { outcome: "declined" }
      try {
        result = await withLinkClinic(database, input.token, async (scope) => {
          if (input.action === "accept") return accept(scope, offerId)
          const released = await releaseOffer(
            scope,
            offerId,
            "declined",
            clock().toISOString(),
            newId,
          )
          if (!released) throw new AppError("VALIDATION_ERROR")
          return { outcome: "declined" as const }
        })
      } catch (error) {
        if (
          causeChain(error).some(
            (cause) =>
              cause.code === "23P01" &&
              String(cause.constraint).startsWith("appointments_"),
          )
        ) {
          throw new AppError("CONFLICT")
        }
        throw error
      }
      if (result === null) throw new AppError("CONFLICT")
      return result
    },
  }
}
