import type {
  scheduleExceptionListQuerySchema,
  scheduleExceptionSchema,
  scheduleListQuerySchema,
  scheduleSchema,
} from "@clinic-os/shared/administration"
import type { Id, Instant } from "@clinic-os/shared/base"
import type { z } from "zod"
import { AppError } from "../../lib/http.ts"
import type { TenantContext } from "../../lib/tenancy.ts"
import {
  branchIsActive,
  countBookedOn,
  countExceptions,
  countSchedules,
  type ExceptionRow,
  extrasFor,
  findException,
  findSchedule,
  insertException,
  insertSchedule,
  listExceptions,
  listSchedules,
  lockActiveProvider,
  type ScheduleRow,
  softDeleteException,
  softDeleteSchedule,
  updateException,
  updateSchedule,
  weeklyRowsFor,
  writeAudit,
} from "./repo.ts"

type ScheduleInput = z.infer<typeof scheduleSchema>
type ExceptionInput = z.infer<typeof scheduleExceptionSchema>
type ScheduleQuery = z.infer<typeof scheduleListQuerySchema>
type ExceptionQuery = z.infer<typeof scheduleExceptionListQuerySchema>

export interface WorkingHoursServiceDeps {
  readonly clock: () => Date
  readonly newId: () => Id
}

export interface ScheduleView {
  readonly id: Id
  readonly providerId: Id
  readonly branchId: Id
  readonly weekday: number
  readonly startTime: string
  readonly endTime: string
  readonly slotMin: number
}

export interface ExceptionView {
  readonly id: Id
  readonly providerId: Id
  readonly branchId: Id
  readonly date: string
  readonly kind: "off" | "extra"
  readonly startTime: string | null
  readonly endTime: string | null
  readonly reason: string | null
}

export interface Page<View> {
  readonly data: readonly View[]
  readonly page: number
  readonly pageSize: number
  readonly total: number
}

export interface CreatedException {
  readonly view: ExceptionView
  // Present only for off exceptions: booked or confirmed visits that now need a new time.
  readonly bookedCount: number | null
}

export interface WorkingHoursService {
  listSchedules(
    scope: TenantContext,
    query: ScheduleQuery,
  ): Promise<Page<ScheduleView>>
  createSchedule(
    scope: TenantContext,
    input: ScheduleInput,
  ): Promise<ScheduleView>
  patchSchedule(
    scope: TenantContext,
    id: Id,
    input: ScheduleInput,
  ): Promise<ScheduleView>
  removeSchedule(scope: TenantContext, id: Id): Promise<void>
  listExceptions(
    scope: TenantContext,
    query: ExceptionQuery,
  ): Promise<Page<ExceptionView>>
  createException(
    scope: TenantContext,
    input: ExceptionInput,
  ): Promise<CreatedException>
  patchException(
    scope: TenantContext,
    id: Id,
    input: ExceptionInput,
  ): Promise<ExceptionView>
  removeException(scope: TenantContext, id: Id): Promise<void>
}

// Named constraints that a duplicate active row trips. Both map to 409.
const CONFLICT_CONSTRAINTS = new Set([
  "schedules_slot_window_uq",
  "schedule_exceptions_off_uq",
  "schedule_exceptions_extra_uq",
])

async function withConflictMapping<Result>(
  work: () => Promise<Result>,
): Promise<Result> {
  try {
    return await work()
  } catch (error: unknown) {
    const constraint = constraintOf(error)
    if (constraint !== undefined && CONFLICT_CONSTRAINTS.has(constraint)) {
      throw new AppError("CONFLICT")
    }
    throw error
  }
}

function constraintOf(error: unknown): string | undefined {
  const seen = new Set<unknown>()
  let current: unknown = error
  while (
    typeof current === "object" &&
    current !== null &&
    !seen.has(current)
  ) {
    seen.add(current)
    const candidate = current as {
      code?: unknown
      constraint?: unknown
      cause?: unknown
    }
    if (
      candidate.code === "23505" &&
      typeof candidate.constraint === "string"
    ) {
      return candidate.constraint
    }
    current = candidate.cause
  }
  return undefined
}

// "24:00" is the end of the Cairo day, so it compares as 1440 minutes.
function minutesOf(value: string): number {
  if (value === "24:00") return 24 * 60
  return Number(value.slice(0, 2)) * 60 + Number(value.slice(3, 5))
}

// Touching windows do not overlap: 10:00–11:00 follows 09:00–10:00.
function overlaps(
  a: { startTime: string | null; endTime: string | null },
  b: { startTime: string | null; endTime: string | null },
): boolean {
  if (a.startTime === null || a.endTime === null) return false
  if (b.startTime === null || b.endTime === null) return false
  return (
    minutesOf(a.startTime) < minutesOf(b.endTime) &&
    minutesOf(b.startTime) < minutesOf(a.endTime)
  )
}

function sortedKeys(record: object): string[] {
  return Object.keys(record).sort()
}

function scheduleView(row: ScheduleRow): ScheduleView {
  return {
    id: row.id,
    providerId: row.providerId,
    branchId: row.branchId,
    weekday: row.weekday,
    startTime: row.startTime,
    endTime: row.endTime,
    slotMin: row.slotMin,
  }
}

function exceptionView(row: ExceptionRow): ExceptionView {
  return {
    id: row.id,
    providerId: row.providerId,
    branchId: row.branchId,
    date: row.date,
    kind: row.kind,
    startTime: row.startTime,
    endTime: row.endTime,
    reason: row.reason,
  }
}

function immutableIdentity(): AppError {
  return new AppError("VALIDATION_ERROR", [{ path: "body", code: "immutable" }])
}

export function createWorkingHoursService(
  deps: WorkingHoursServiceDeps,
): WorkingHoursService {
  const now = (): Instant => deps.clock().toISOString()

  async function requireProvider(
    scope: TenantContext,
    providerId: Id,
  ): Promise<void> {
    if (!(await lockActiveProvider(scope, providerId)))
      throw new AppError("NOT_FOUND")
  }

  async function requireBranch(
    scope: TenantContext,
    branchId: Id,
  ): Promise<void> {
    if (!(await branchIsActive(scope, branchId)))
      throw new AppError("NOT_FOUND")
  }

  async function assertNoWeeklyOverlap(
    scope: TenantContext,
    input: {
      providerId: Id
      weekday: number
      startTime: string
      endTime: string
    },
    excludeId: Id | null,
  ): Promise<void> {
    const rows = await weeklyRowsFor(scope, input.providerId, input.weekday)
    if (rows.some((row) => row.id !== excludeId && overlaps(row, input))) {
      throw new AppError("CONFLICT")
    }
  }

  async function assertNoExtraOverlap(
    scope: TenantContext,
    input: {
      providerId: Id
      date: string
      startTime: string | null
      endTime: string | null
    },
    excludeId: Id | null,
  ): Promise<void> {
    const rows = await extrasFor(scope, input.providerId, input.date)
    if (rows.some((row) => row.id !== excludeId && overlaps(row, input))) {
      throw new AppError("CONFLICT")
    }
  }

  return {
    async listSchedules(scope, query) {
      const filter = {
        ...(query.providerId === undefined
          ? {}
          : { providerId: query.providerId }),
        ...(query.branchId === undefined ? {} : { branchId: query.branchId }),
      }
      const [rows, total] = await Promise.all([
        listSchedules(scope, filter, query),
        countSchedules(scope, filter),
      ])
      return {
        data: rows.map(scheduleView),
        page: query.page,
        pageSize: query.pageSize,
        total,
      }
    },

    async createSchedule(scope, input) {
      await requireProvider(scope, input.providerId)
      await requireBranch(scope, input.branchId)
      await assertNoWeeklyOverlap(scope, input, null)
      const at = now()
      const row = await withConflictMapping(() =>
        insertSchedule(scope, { id: deps.newId(), ...input, now: at }),
      )
      await writeAudit(scope, {
        id: deps.newId(),
        entity: "schedule",
        entityId: row.id,
        action: "create",
        fields: sortedKeys(input),
        createdAt: at,
      })
      return scheduleView(row)
    },

    async patchSchedule(scope, id, input) {
      await requireProvider(scope, input.providerId)
      const current = await findSchedule(scope, id)
      if (current === undefined) throw new AppError("NOT_FOUND")
      if (
        current.providerId !== input.providerId ||
        current.branchId !== input.branchId
      ) {
        throw immutableIdentity()
      }
      const changed = [
        current.weekday !== input.weekday && "weekday",
        current.startTime !== input.startTime && "startTime",
        current.endTime !== input.endTime && "endTime",
        current.slotMin !== input.slotMin && "slotMin",
      ].filter((field): field is string => typeof field === "string")
      if (changed.length === 0) return scheduleView(current)

      await assertNoWeeklyOverlap(scope, input, id)
      const at = now()
      const updated = await withConflictMapping(() =>
        updateSchedule(scope, id, {
          weekday: input.weekday,
          startTime: input.startTime,
          endTime: input.endTime,
          slotMin: input.slotMin,
          updatedAt: at,
        }),
      )
      if (updated === undefined) throw new AppError("NOT_FOUND")
      await writeAudit(scope, {
        id: deps.newId(),
        entity: "schedule",
        entityId: id,
        action: "update",
        fields: changed.sort(),
        createdAt: at,
      })
      return scheduleView(updated)
    },

    async removeSchedule(scope, id) {
      const current = await findSchedule(scope, id)
      if (current === undefined) throw new AppError("NOT_FOUND")
      await requireProvider(scope, current.providerId)
      const at = now()
      if (!(await softDeleteSchedule(scope, id, at)))
        throw new AppError("NOT_FOUND")
      await writeAudit(scope, {
        id: deps.newId(),
        entity: "schedule",
        entityId: id,
        action: "delete",
        fields: ["deletedAt"],
        createdAt: at,
      })
    },

    async listExceptions(scope, query) {
      const filter = {
        ...(query.providerId === undefined
          ? {}
          : { providerId: query.providerId }),
        ...(query.branchId === undefined ? {} : { branchId: query.branchId }),
        ...(query.date === undefined ? {} : { date: query.date }),
      }
      const [rows, total] = await Promise.all([
        listExceptions(scope, filter, query),
        countExceptions(scope, filter),
      ])
      return {
        data: rows.map(exceptionView),
        page: query.page,
        pageSize: query.pageSize,
        total,
      }
    },

    async createException(scope, input) {
      await requireProvider(scope, input.providerId)
      await requireBranch(scope, input.branchId)
      const window =
        input.kind === "extra"
          ? { startTime: input.startTime, endTime: input.endTime }
          : { startTime: null, endTime: null }
      if (input.kind === "extra") {
        await assertNoExtraOverlap(
          scope,
          { providerId: input.providerId, date: input.date, ...window },
          null,
        )
      }
      const at = now()
      const row = await withConflictMapping(() =>
        insertException(scope, {
          id: deps.newId(),
          providerId: input.providerId,
          branchId: input.branchId,
          date: input.date,
          kind: input.kind,
          startTime: window.startTime,
          endTime: window.endTime,
          reason: input.reason ?? null,
          now: at,
        }),
      )
      await writeAudit(scope, {
        id: deps.newId(),
        entity: "schedule_exception",
        entityId: row.id,
        action: "create",
        fields: sortedKeys(input),
        createdAt: at,
      })
      const bookedCount =
        input.kind === "off"
          ? await countBookedOn(
              scope,
              input.providerId,
              input.branchId,
              input.date,
            )
          : null
      return { view: exceptionView(row), bookedCount }
    },

    async patchException(scope, id, input) {
      await requireProvider(scope, input.providerId)
      const current = await findException(scope, id)
      if (current === undefined) throw new AppError("NOT_FOUND")
      if (
        current.providerId !== input.providerId ||
        current.branchId !== input.branchId
      ) {
        throw immutableIdentity()
      }
      const window =
        input.kind === "extra"
          ? { startTime: input.startTime, endTime: input.endTime }
          : { startTime: null, endTime: null }
      const reason = input.reason ?? null
      const changed = [
        current.date !== input.date && "date",
        current.kind !== input.kind && "kind",
        current.startTime !== window.startTime && "startTime",
        current.endTime !== window.endTime && "endTime",
        current.reason !== reason && "reason",
      ].filter((field): field is string => typeof field === "string")
      if (changed.length === 0) return exceptionView(current)

      if (input.kind === "extra") {
        await assertNoExtraOverlap(
          scope,
          { providerId: input.providerId, date: input.date, ...window },
          id,
        )
      }
      const at = now()
      const updated = await withConflictMapping(() =>
        updateException(scope, id, {
          date: input.date,
          kind: input.kind,
          startTime: window.startTime,
          endTime: window.endTime,
          reason,
          updatedAt: at,
        }),
      )
      if (updated === undefined) throw new AppError("NOT_FOUND")
      await writeAudit(scope, {
        id: deps.newId(),
        entity: "schedule_exception",
        entityId: id,
        action: "update",
        fields: changed.sort(),
        createdAt: at,
      })
      return exceptionView(updated)
    },

    async removeException(scope, id) {
      const current = await findException(scope, id)
      if (current === undefined) throw new AppError("NOT_FOUND")
      await requireProvider(scope, current.providerId)
      const at = now()
      if (!(await softDeleteException(scope, id, at)))
        throw new AppError("NOT_FOUND")
      await writeAudit(scope, {
        id: deps.newId(),
        entity: "schedule_exception",
        entityId: id,
        action: "delete",
        fields: ["deletedAt"],
        createdAt: at,
      })
    },
  }
}
