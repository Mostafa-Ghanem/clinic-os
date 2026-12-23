import {
  type Id,
  type Instant,
  idSchema,
  instantSchema,
  type Mobile,
  mobileSchema,
} from "@clinic-os/shared/base"
import type { ReminderKind } from "@clinic-os/shared/reminders"
import { sql } from "drizzle-orm"
import type { PgRemoteDatabase } from "drizzle-orm/pg-proxy"
import { z } from "zod"

export interface OutboxScope {
  readonly clinicId: Id
  readonly orm: PgRemoteDatabase
}

export interface AppointmentSnapshot {
  readonly id: Id
  readonly startsAt: Instant
  readonly status: string
  readonly source: "online" | "phone" | "walk_in"
  readonly phoneE164: Mobile | null
}

export interface PendingOutbound {
  readonly id: Id
  readonly kind: ReminderKind
  readonly channel: "chat" | "sms"
  readonly toE164: Mobile
  readonly idempotencyKey: string
  readonly scheduledAt: Instant
}

export interface OutboxRepository {
  loadAppointment(
    scope: OutboxScope,
    id: Id,
  ): Promise<AppointmentSnapshot | undefined>
  listPending(scope: OutboxScope, id: Id): Promise<readonly PendingOutbound[]>
  syncPending(
    scope: OutboxScope,
    id: Id,
    messages: readonly PendingOutbound[],
    now: Instant,
  ): Promise<void>
  listRepairPage(
    scope: OutboxScope,
    afterId: Id | null,
    limit: number,
  ): Promise<{
    readonly appointmentIds: readonly Id[]
    readonly nextCursor: Id | null
  }>
  expirePendingOtps(
    scope: OutboxScope,
    now: Instant,
    limit: number,
  ): Promise<number>
}

const appointmentRowSchema = z.strictObject({
  id: idSchema,
  starts_at: instantSchema,
  status: z.string(),
  source: z.enum(["online", "phone", "walk_in"]),
  phone_e164: mobileSchema.nullable(),
})

const pendingRowSchema = z.strictObject({
  id: idSchema,
  kind: z.enum(["booking_confirmation", "reminder_24h", "reminder_2h"]),
  channel: z.enum(["chat", "sms"]),
  to_e164: mobileSchema,
  idempotency_key: z.string(),
  scheduled_at: instantSchema,
})

const idRowSchema = z.strictObject({ id: idSchema })

export const outboxRepository: OutboxRepository = {
  async loadAppointment(scope, id) {
    const rows = z.array(appointmentRowSchema).parse(
      await scope.orm.execute(sql`
        SELECT
          a.id,
          to_char(a.starts_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS starts_at,
          a.status,
          a.source,
          p.phone_e164
        FROM appointments a
        JOIN patients p
          ON p.clinic_id = a.clinic_id
         AND p.id = a.patient_id
         AND p.deleted_at IS NULL
        WHERE a.clinic_id = ${scope.clinicId}
          AND a.id = ${id}
          AND a.deleted_at IS NULL
        LIMIT 1
      `),
    )
    const row = rows[0]
    if (row === undefined) return undefined
    return {
      id: row.id,
      startsAt: row.starts_at,
      status: row.status,
      source: row.source,
      phoneE164: row.phone_e164,
    }
  },

  async listPending(scope, id) {
    const rows = z.array(pendingRowSchema).parse(
      await scope.orm.execute(sql`
        SELECT
          id,
          kind,
          channel,
          to_e164,
          idempotency_key,
          to_char(scheduled_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS scheduled_at
        FROM outbound_messages
        WHERE clinic_id = ${scope.clinicId}
          AND appointment_id = ${id}
          AND kind IN ('booking_confirmation', 'reminder_24h', 'reminder_2h')
          AND status = 'pending'
          AND deleted_at IS NULL
        ORDER BY id ASC
      `),
    )
    return rows.map((row) => ({
      id: row.id,
      kind: row.kind,
      channel: row.channel,
      toE164: row.to_e164,
      idempotencyKey: row.idempotency_key,
      scheduledAt: row.scheduled_at,
    }))
  },

  async syncPending(scope, id, messages, now) {
    const desired = new Set(
      messages.map((m) => `${m.channel}\0${m.idempotencyKey}\0${m.toE164}`),
    )
    const active = await outboxRepository.listPending(scope, id)
    for (const row of active) {
      if (desired.has(`${row.channel}\0${row.idempotencyKey}\0${row.toE164}`)) {
        continue
      }
      await scope.orm.execute(sql`
        UPDATE outbound_messages
        SET deleted_at = ${now}, updated_at = ${now}
        WHERE clinic_id = ${scope.clinicId}
          AND id = ${row.id}
          AND status = 'pending'
          AND deleted_at IS NULL
      `)
    }
    for (const message of messages) {
      await scope.orm.execute(sql`
        INSERT INTO outbound_messages (
          id, clinic_id, appointment_id, kind, channel, to_e164,
          status, idempotency_key, scheduled_at, created_at, updated_at
        ) VALUES (
          ${message.id}, ${scope.clinicId}, ${id}, ${message.kind},
          ${message.channel}, ${message.toE164}, 'pending',
          ${message.idempotencyKey}, ${message.scheduledAt}, ${now}, ${now}
        )
        ON CONFLICT (clinic_id, channel, idempotency_key) DO UPDATE SET
          deleted_at = NULL,
          scheduled_at = EXCLUDED.scheduled_at,
          updated_at = EXCLUDED.updated_at
        WHERE outbound_messages.status = 'pending'
          AND outbound_messages.deleted_at IS NOT NULL
          AND outbound_messages.to_e164 = EXCLUDED.to_e164
      `)
    }
  },

  async listRepairPage(scope, afterId, limit) {
    const pageSize = Math.max(1, Math.min(Math.trunc(limit), 500))
    const rows = z.array(idRowSchema).parse(
      afterId === null
        ? await scope.orm.execute(sql`
            SELECT id
            FROM appointments
            WHERE clinic_id = ${scope.clinicId}
              AND deleted_at IS NULL
            ORDER BY id ASC
            LIMIT ${pageSize + 1}
          `)
        : await scope.orm.execute(sql`
            SELECT id
            FROM appointments
            WHERE clinic_id = ${scope.clinicId}
              AND deleted_at IS NULL
              AND id > ${afterId}
            ORDER BY id ASC
            LIMIT ${pageSize + 1}
          `),
    )
    const slice = rows.slice(0, pageSize).map((row) => row.id)
    const nextCursor =
      rows.length > pageSize ? (slice[slice.length - 1] ?? null) : null
    return { appointmentIds: slice, nextCursor }
  },

  async expirePendingOtps(scope, now, limit) {
    const batchSize = Math.max(1, Math.min(Math.trunc(limit), 500))
    const rows = z.array(idRowSchema).parse(
      await scope.orm.execute(sql`
        WITH expired AS (
          SELECT m.id
          FROM outbound_messages m
          JOIN booking_phone_challenges c
            ON c.clinic_id = m.clinic_id
           AND c.id = m.phone_challenge_id
          WHERE m.clinic_id = ${scope.clinicId}
            AND m.kind = 'phone_otp'
            AND m.status = 'pending'
            AND m.deleted_at IS NULL
            AND (c.deleted_at IS NOT NULL OR c.expires_at <= ${now})
          ORDER BY m.id ASC
          LIMIT ${batchSize}
        )
        UPDATE outbound_messages m
        SET status = 'failed',
            failed_at = ${now},
            failure_code = 'otp_expired',
            updated_at = ${now}
        FROM expired
        WHERE m.clinic_id = ${scope.clinicId}
          AND m.id = expired.id
          AND m.status = 'pending'
        RETURNING m.id
      `),
    )
    return rows.length
  },
}
