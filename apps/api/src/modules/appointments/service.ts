import { randomInt } from "node:crypto"
import { clinics } from "@clinic-os/db/schema/locations"
import type {
  Appointment,
  AppointmentBookingOptions,
  AppointmentCalendarQuery,
  AppointmentCreate,
  AppointmentList,
  AppointmentPatch,
  AppointmentSlots,
  AppointmentSlotsQuery,
  PatientVisits,
} from "@clinic-os/shared/appointments"
import {
  canReschedule,
  transitionDecision,
} from "@clinic-os/shared/appointments"
import type { Id, Instant } from "@clinic-os/shared/base"
import {
  cairoDate,
  cairoDayBounds,
  freeSlots,
} from "@clinic-os/shared/free-slots"
import { hasPermission, roleSchema } from "@clinic-os/shared/permissions"
import { eq } from "drizzle-orm"
import { v7 as uuidv7 } from "uuid"
import { AppError } from "../../lib/http.ts"
import type { TenantContext } from "../../lib/tenancy.ts"
import { outboxRepository } from "../messaging/outbox-repo.ts"
import {
  type ClinicMessagingSettings,
  reconcileAppointment,
} from "../messaging/outbox-service.ts"
import { preferencesRepository } from "../messaging/preferences-repo.ts"
import { offerFreedSlot } from "../waitlist/offers.ts"
import {
  appendAudit,
  appendEvent,
  enqueue,
  enter,
  findEnding,
  finish,
  type LockedAppointment,
  lockAppointment,
  removeWaiting,
  updateAppointment,
} from "./mutation-repo.ts"
import {
  bookingOptions,
  getAppointment,
  insertAppointment,
  listDay,
  patientVisits,
  slotInputs,
} from "./repo.ts"

const BOOKING_CODE_ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ"
const BOOKING_CODE_LENGTH = 12
const MIN_PLANNING_DATE = "2000-01-01"
const MAX_PLANNING_DATE = "2099-12-31"
// How far ahead a patient's account looks.
const COMING_DAYS = 30

const CONFLICT_23P01_CONSTRAINTS = new Set([
  "appointments_provider_time_excl",
  "appointments_room_time_excl",
])
const CONFLICT_23505_CONSTRAINTS = new Set([
  "appointments_clinic_id_booking_code_key",
])

export type AppointmentDepositState = "none" | "pending" | "paid" | "cancelled"

type DepositScope = Pick<TenantContext, "clinicId" | "orm">

export interface AppointmentDepositPort {
  getState(
    scope: DepositScope,
    appointmentId: Id,
  ): Promise<AppointmentDepositState>
  cancelPending(
    scope: DepositScope,
    appointmentId: Id,
    now: Instant,
  ): Promise<void>
}

export interface AppointmentReconcileInput {
  readonly appointmentId: Id
  readonly now: Instant
  readonly newlyConfirmed: boolean
}

export interface AppointmentsServiceDeps {
  readonly clock?: () => Date
  readonly newId?: () => Id
  readonly bookingCode?: () => string
  readonly deposits?: AppointmentDepositPort
  readonly reconcile?: (
    scope: TenantContext,
    input: AppointmentReconcileInput,
  ) => Promise<void>
  // Offers a slot that a cancellation or reschedule just released.
  readonly slotFreed?: typeof offerFreedSlot
}

async function readClinicMessagingSettings(
  scope: TenantContext,
): Promise<ClinicMessagingSettings | undefined> {
  const [clinic] = await scope.orm
    .select({
      remindersEnabled: clinics.remindersEnabled,
      reminderChannel: clinics.reminderChannel,
    })
    .from(clinics)
    .where(eq(clinics.id, scope.clinicId))
    .limit(1)
  return clinic
}

export function generateBookingCode(): string {
  let code = ""
  for (let i = 0; i < BOOKING_CODE_LENGTH; i += 1) {
    code += BOOKING_CODE_ALPHABET[randomInt(BOOKING_CODE_ALPHABET.length)]
  }
  return code
}

function mapConflictError(error: unknown): never {
  let current: unknown = error
  while (typeof current === "object" && current !== null) {
    const record = current as {
      code?: unknown
      constraint?: unknown
      constraint_name?: unknown
      cause?: unknown
    }
    const constraint =
      typeof record.constraint === "string"
        ? record.constraint
        : typeof record.constraint_name === "string"
          ? record.constraint_name
          : undefined
    if (
      record.code === "23P01" &&
      constraint !== undefined &&
      CONFLICT_23P01_CONSTRAINTS.has(constraint)
    ) {
      throw new AppError("CONFLICT")
    }
    if (
      record.code === "23505" &&
      constraint !== undefined &&
      CONFLICT_23505_CONSTRAINTS.has(constraint)
    ) {
      throw new AppError("CONFLICT")
    }
    current = record.cause
  }
  throw error
}

function assertBookableStart(startsAt: string, nowMs: number): string {
  const startMs = Date.parse(startsAt)
  if (Number.isNaN(startMs) || startMs < nowMs) {
    throw new AppError("VALIDATION_ERROR", [
      { path: "body.startsAt", code: "invalid_value" },
    ])
  }
  const date = cairoDate(startsAt)
  if (date < MIN_PLANNING_DATE || date > MAX_PLANNING_DATE) {
    throw new AppError("VALIDATION_ERROR", [
      { path: "body.startsAt", code: "invalid_value" },
    ])
  }
  return date
}

function canPatchAppointment(
  scope: TenantContext,
  locked: LockedAppointment,
  input: AppointmentPatch,
): boolean {
  if (hasPermission(scope.role, "appointments:write")) {
    return true
  }
  if (scope.role !== "doctor" || locked.providerUserId !== scope.userId) {
    return false
  }
  return (
    input.action === "transition" &&
    (input.status === "in_room" || input.status === "done")
  )
}

async function requireAppointmentDto(
  scope: TenantContext,
  id: Id,
): Promise<Appointment> {
  const dto = await getAppointment(scope, id)
  if (dto === undefined) {
    throw new AppError("NOT_FOUND")
  }
  return dto
}

export function createAppointmentsService(deps: AppointmentsServiceDeps = {}) {
  const clock = deps.clock ?? (() => new Date())
  const newId = deps.newId ?? (() => uuidv7())
  const bookingCode = deps.bookingCode ?? generateBookingCode
  const slotFreed = deps.slotFreed ?? offerFreedSlot
  const reconcile =
    deps.reconcile ??
    (async (scope: TenantContext, input: AppointmentReconcileInput) => {
      const settings = await readClinicMessagingSettings(scope)
      if (settings === undefined) return
      await reconcileAppointment(
        { clinicId: scope.clinicId, orm: scope.orm },
        {
          appointmentId: input.appointmentId,
          now: input.now,
          settings,
          newlyConfirmed: input.newlyConfirmed,
        },
        {
          repository: outboxRepository,
          getPreference: preferencesRepository.read,
          newId,
        },
      )
    })

  return {
    list(
      scope: TenantContext,
      query: AppointmentCalendarQuery,
    ): Promise<AppointmentList> {
      return listDay(scope, query)
    },

    // Coming means from tomorrow on the clinic's calendar; today has its own read.
    forPatient(scope: TenantContext, patientId: Id): Promise<PatientVisits> {
      const noon = Date.parse(`${cairoDate(clock().toISOString())}T12:00:00Z`)
      const day = (ahead: number) =>
        new Date(noon + ahead * 86_400_000).toISOString().slice(0, 10)
      return patientVisits(scope, patientId, {
        startsAt: cairoDayBounds(day(1)).startsAt,
        endsAt: cairoDayBounds(day(COMING_DAYS)).endsAt,
      })
    },

    get(scope: TenantContext, id: Id): Promise<Appointment> {
      return requireAppointmentDto(scope, id)
    },

    // Null until the appointment is done. The name is read separately.
    async ending(scope: TenantContext, id: Id) {
      await requireAppointmentDto(scope, id)
      const row = await findEnding(scope, id)
      if (row === undefined) return null
      const role = roleSchema.safeParse(
        (row.diffJson as { readonly role?: unknown } | null)?.role,
      )
      return {
        actorId: row.actorId,
        role: role.success ? role.data : null,
        at: new Date(row.at).toISOString(),
      }
    },

    options(scope: TenantContext): Promise<AppointmentBookingOptions["data"]> {
      return bookingOptions(scope)
    },

    async slots(
      scope: TenantContext,
      query: AppointmentSlotsQuery,
    ): Promise<AppointmentSlots["data"]> {
      const inputs = await slotInputs(scope, query, {
        lockProvider: false,
        providerPath: "query.providerId",
      })
      return freeSlots({
        ...inputs,
        now: clock().toISOString(),
      })
    },

    async create(
      scope: TenantContext,
      input: AppointmentCreate,
    ): Promise<Appointment> {
      const nowDate = clock()
      const now = nowDate.toISOString()
      const date = assertBookableStart(input.startsAt, nowDate.getTime())

      const inputs = await slotInputs(
        scope,
        {
          date,
          branchId: input.branchId,
          providerId: input.providerId,
          serviceId: input.serviceId,
          roomId: input.roomId,
        },
        { lockProvider: true, providerPath: "body.providerId" },
      )
      const offered = freeSlots({ ...inputs, now })
      const matched = offered.find((slot) => slot.startsAt === input.startsAt)
      if (matched === undefined) {
        throw new AppError("CONFLICT")
      }

      const id = newId()
      const code = bookingCode()
      const createdFields = [
        "branchId",
        "endsAt",
        "patientId",
        "providerId",
        ...(input.roomId !== null ? ["roomId"] : []),
        "serviceId",
        "source",
        "startsAt",
        "status",
      ].sort()

      try {
        const created = await insertAppointment(scope, {
          id,
          patientId: input.patientId,
          providerId: input.providerId,
          branchId: input.branchId,
          serviceId: input.serviceId,
          roomId: input.roomId,
          startsAt: matched.startsAt,
          endsAt: matched.endsAt,
          status: "booked",
          source: input.source,
          bookingCode: code,
          notes: input.notes,
          createdAt: now,
          updatedAt: now,
        })
        await appendEvent(scope, {
          id: newId(),
          appointmentId: id,
          fromStatus: null,
          toStatus: "booked",
          at: now,
        })
        await appendAudit(scope, {
          id: newId(),
          entityId: id,
          action: "create",
          diffJson: { fields: createdFields },
          createdAt: now,
        })
        await reconcile(scope, {
          appointmentId: id,
          now,
          newlyConfirmed: false,
        })
        return created
      } catch (error) {
        mapConflictError(error)
      }
    },

    async patch(
      scope: TenantContext,
      id: Id,
      input: AppointmentPatch,
    ): Promise<Appointment> {
      const nowDate = clock()
      const now = nowDate.toISOString()
      const locked = await lockAppointment(scope, id)
      if (locked === undefined) {
        throw new AppError("NOT_FOUND")
      }
      if (!canPatchAppointment(scope, locked, input)) {
        throw new AppError("FORBIDDEN")
      }

      if (input.action === "transition") {
        const decision = transitionDecision(locked.status, input.status)
        if (decision === "invalid") {
          throw new AppError("CONFLICT")
        }
        if (decision === "noop") {
          return requireAppointmentDto(scope, id)
        }
        if (
          input.status === "arrived" &&
          cairoDate(now) < cairoDate(locked.startsAt)
        ) {
          throw new AppError("CONFLICT")
        }
        if (
          input.status === "no_show" &&
          nowDate.getTime() < Date.parse(locked.endsAt)
        ) {
          throw new AppError("CONFLICT")
        }

        if (locked.source === "online" && deps.deposits !== undefined) {
          const depositState = await deps.deposits.getState(scope, id)
          if (
            depositState === "pending" &&
            (input.status === "confirmed" || input.status === "arrived")
          ) {
            throw new AppError("CONFLICT")
          }
          if (depositState === "paid" && input.status === "cancelled") {
            throw new AppError("CONFLICT")
          }
          if (depositState === "pending" && input.status === "cancelled") {
            await deps.deposits.cancelPending(scope, id, now)
          }
        }

        await updateAppointment(scope, id, { status: input.status }, now)
        if (input.status === "arrived") {
          await enqueue(scope, { id: newId(), appointmentId: id, now })
        } else if (input.status === "in_room") {
          await enter(scope, id, now)
        } else if (input.status === "done") {
          await finish(scope, id, now)
        } else if (
          locked.status === "arrived" &&
          input.status === "cancelled"
        ) {
          await removeWaiting(scope, id, now)
        }

        await appendEvent(scope, {
          id: newId(),
          appointmentId: id,
          fromStatus: locked.status,
          toStatus: input.status,
          at: now,
        })
        await appendAudit(scope, {
          id: newId(),
          entityId: id,
          action: "status_change",
          // Who ended a visit is shown later, so their role is kept too.
          diffJson: {
            fromStatus: locked.status,
            toStatus: input.status,
            ...(input.status === "done" ? { role: scope.role } : {}),
          },
          createdAt: now,
        })
        await reconcile(scope, {
          appointmentId: id,
          now,
          newlyConfirmed:
            input.status === "confirmed" && locked.status !== "confirmed",
        })
        if (input.status === "cancelled") {
          await slotFreed(scope, locked, now, newId)
        }
        return requireAppointmentDto(scope, id)
      }

      if (input.action === "reschedule") {
        if (!canReschedule(locked.status)) {
          throw new AppError("CONFLICT")
        }
        if (input.startsAt === locked.startsAt) {
          return requireAppointmentDto(scope, id)
        }
        const date = assertBookableStart(input.startsAt, nowDate.getTime())
        const inputs = await slotInputs(
          scope,
          {
            date,
            branchId: locked.branchId,
            providerId: locked.providerId,
            serviceId: locked.serviceId,
            roomId: locked.roomId,
            excludeAppointmentId: id,
          },
          { lockProvider: true, providerPath: "body.providerId" },
        )
        const offered = freeSlots({ ...inputs, now })
        const matched = offered.find((slot) => slot.startsAt === input.startsAt)
        if (matched === undefined) {
          throw new AppError("CONFLICT")
        }

        try {
          await updateAppointment(
            scope,
            id,
            { startsAt: matched.startsAt, endsAt: matched.endsAt },
            now,
          )
          await appendAudit(scope, {
            id: newId(),
            entityId: id,
            action: "update",
            diffJson: { fields: ["endsAt", "startsAt"] },
            createdAt: now,
          })
          await reconcile(scope, {
            appointmentId: id,
            now,
            newlyConfirmed: false,
          })
          await slotFreed(scope, locked, now, newId)
          return requireAppointmentDto(scope, id)
        } catch (error) {
          mapConflictError(error)
        }
      }

      if (input.notes === locked.notes) {
        return requireAppointmentDto(scope, id)
      }
      await updateAppointment(scope, id, { notes: input.notes }, now)
      await appendAudit(scope, {
        id: newId(),
        entityId: id,
        action: "update",
        diffJson: { fields: ["notes"] },
        createdAt: now,
      })
      return requireAppointmentDto(scope, id)
    },
  }
}
