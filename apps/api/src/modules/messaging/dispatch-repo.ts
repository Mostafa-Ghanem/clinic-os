import {
  type Id,
  type Instant,
  idSchema,
  instantSchema,
  type Mobile,
  mobileSchema,
} from "@clinic-os/shared/base"
import {
  type MessageTemplate,
  messageTemplateSchema,
} from "@clinic-os/shared/booking-settings"
import type { ReminderKind } from "@clinic-os/shared/reminders"
import { sql } from "drizzle-orm"
import type { PgRemoteDatabase } from "drizzle-orm/pg-proxy"
import { z } from "zod"

export interface DispatchScope {
  readonly clinicId: Id
  readonly orm: PgRemoteDatabase
}

export interface ClaimedMessage {
  readonly id: Id
  readonly appointmentId: Id
  readonly kind: ReminderKind
  readonly channel: "chat" | "sms"
  readonly toE164: Mobile
  readonly idempotencyKey: string
  readonly attempt: number
  readonly clinicName: string
  readonly bookingCode: string
  readonly startsAt: Instant
  readonly smsFallback: boolean
  readonly template: MessageTemplate
}

export type ClaimResult =
  | { readonly kind: "skip" }
  | { readonly kind: "retired" }
  | { readonly kind: "claimed"; readonly message: ClaimedMessage }

const rowSchema = z.strictObject({
  id: idSchema,
  appointment_id: idSchema.nullable(),
  kind: z.enum(["booking_confirmation", "reminder_24h", "reminder_2h"]),
  channel: z.enum(["chat", "sms"]),
  to_e164: mobileSchema,
  idempotency_key: z.string(),
  scheduled_at: instantSchema,
  failure_code: z.string().nullable(),
})

const contextSchema = z.strictObject({
  clinic_name: z.string(),
  reminders_enabled: z.boolean(),
  reminder_channel: z.enum(["chat", "sms"]),
  sms_fallback: z.boolean(),
  starts_at: instantSchema,
  status: z.string(),
  booking_code: z.string(),
  phone_e164: mobileSchema.nullable(),
  opted_in: z.boolean().nullable(),
  stopped_at: instantSchema.nullable(),
})

const templateSchema = z.strictObject({
  body: z.string(),
  variables: z.array(z.string()),
})

const HOUR_MS = 60 * 60_000
const LEASE_MS = 60_000

export function parseRetryAttempt(failureCode: string | null): number {
  if (failureCode === null) return 0
  const match = /^(?:retry|in_flight)_([0-2])(?:_|$)/.exec(failureCode)
  return match ? Number(match[1]) : 0
}

export const dispatchRepository = {
  async claimForDispatch(
    scope: DispatchScope,
    messageId: Id,
    now: Instant,
  ): Promise<ClaimResult> {
    const rows = z.array(rowSchema).parse(
      await scope.orm.execute(sql`
        SELECT
          id,
          appointment_id,
          kind,
          channel,
          to_e164,
          idempotency_key,
          to_char(scheduled_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS scheduled_at,
          failure_code
        FROM outbound_messages
        WHERE clinic_id = ${scope.clinicId}
          AND id = ${messageId}
          AND kind IN ('booking_confirmation', 'reminder_24h', 'reminder_2h')
          AND status = 'pending'
          AND deleted_at IS NULL
        FOR UPDATE
      `),
    )
    const row = rows[0]
    if (!row?.appointment_id) return { kind: "skip" }

    const nowMs = Date.parse(now)
    if (Date.parse(row.scheduled_at) > nowMs) return { kind: "skip" }

    const retire = async (): Promise<ClaimResult> => {
      await scope.orm.execute(sql`
        UPDATE outbound_messages
        SET deleted_at = ${now}, updated_at = ${now}
        WHERE clinic_id = ${scope.clinicId}
          AND id = ${row.id}
          AND status = 'pending'
          AND deleted_at IS NULL
      `)
      return { kind: "retired" }
    }

    const ctxRows = z.array(contextSchema).parse(
      await scope.orm.execute(sql`
        SELECT
          c.name AS clinic_name,
          c.reminders_enabled,
          c.reminder_channel,
          c.sms_fallback,
          to_char(a.starts_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS starts_at,
          a.status,
          a.booking_code,
          p.phone_e164,
          rp.opted_in,
          CASE WHEN rp.stopped_at IS NULL THEN NULL ELSE
            to_char(rp.stopped_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
          END AS stopped_at
        FROM clinics c
        JOIN appointments a
          ON a.clinic_id = c.id
         AND a.id = ${row.appointment_id}
         AND a.deleted_at IS NULL
        JOIN patients p
          ON p.clinic_id = a.clinic_id
         AND p.id = a.patient_id
         AND p.deleted_at IS NULL
        LEFT JOIN reminder_preferences rp
          ON rp.clinic_id = c.id
         AND rp.phone_e164 = ${row.to_e164}
         AND rp.deleted_at IS NULL
        WHERE c.id = ${scope.clinicId}
        LIMIT 1
      `),
    )
    const ctx = ctxRows[0]
    if (!ctx) return retire()

    const startMs = Date.parse(ctx.starts_at)
    const expectedKey =
      row.kind === "booking_confirmation"
        ? `${row.appointment_id}:booking_confirmation`
        : `${row.appointment_id}:${ctx.starts_at}:${row.kind}`
    const channelAllowed =
      row.channel === ctx.reminder_channel ||
      (row.channel === "sms" && ctx.sms_fallback)
    if (
      ctx.status !== "confirmed" ||
      startMs <= nowMs ||
      row.idempotency_key !== expectedKey ||
      ctx.phone_e164 !== row.to_e164 ||
      !channelAllowed
    ) {
      return retire()
    }

    if (row.kind !== "booking_confirmation") {
      const deadlineMs =
        startMs - (row.kind === "reminder_24h" ? 2 * HOUR_MS : 0)
      if (
        !ctx.reminders_enabled ||
        ctx.opted_in !== true ||
        ctx.stopped_at !== null ||
        nowMs >= deadlineMs
      ) {
        return retire()
      }
    }

    const tplRows = z.array(templateSchema).parse(
      await scope.orm.execute(sql`
        SELECT body, variables
        FROM message_templates
        WHERE clinic_id = ${scope.clinicId}
          AND kind = ${row.kind}
          AND locale = 'ar'
          AND deleted_at IS NULL
        LIMIT 1
      `),
    )
    const tpl = tplRows[0]
    if (!tpl) return { kind: "skip" }

    const parsedTemplate = messageTemplateSchema.safeParse({
      kind: row.kind,
      locale: "ar",
      body: tpl.body,
      variables: tpl.variables,
    })
    if (!parsedTemplate.success) return { kind: "skip" }

    const attempt = parseRetryAttempt(row.failure_code)
    const leaseUntil = new Date(nowMs + LEASE_MS).toISOString()
    await scope.orm.execute(sql`
      UPDATE outbound_messages
      SET failure_code = ${`in_flight_${attempt}`},
          scheduled_at = ${leaseUntil},
          updated_at = ${now}
      WHERE clinic_id = ${scope.clinicId}
        AND id = ${row.id}
        AND status = 'pending'
        AND deleted_at IS NULL
    `)

    return {
      kind: "claimed",
      message: {
        id: row.id,
        appointmentId: row.appointment_id,
        kind: row.kind,
        channel: row.channel,
        toE164: row.to_e164,
        idempotencyKey: row.idempotency_key,
        attempt,
        clinicName: ctx.clinic_name,
        bookingCode: ctx.booking_code,
        startsAt: ctx.starts_at,
        smsFallback: ctx.sms_fallback,
        template: parsedTemplate.data,
      },
    }
  },

  async markSent(
    scope: DispatchScope,
    messageId: Id,
    providerMessageId: string,
    now: Instant,
  ): Promise<boolean> {
    const rows = await scope.orm.execute(sql`
      UPDATE outbound_messages
      SET status = 'sent',
          sent_at = ${now},
          provider_msg_id = ${providerMessageId},
          failure_code = NULL,
          updated_at = ${now}
      WHERE clinic_id = ${scope.clinicId}
        AND id = ${messageId}
        AND status = 'pending'
        AND deleted_at IS NULL
      RETURNING id
    `)
    return rows.length === 1
  },

  async markRetryScheduled(
    scope: DispatchScope,
    messageId: Id,
    nextAttempt: number,
    code: "timeout" | "unavailable",
    nextScheduledAt: Instant,
    now: Instant,
  ): Promise<boolean> {
    const rows = await scope.orm.execute(sql`
      UPDATE outbound_messages
      SET scheduled_at = ${nextScheduledAt},
          failure_code = ${`retry_${nextAttempt}_${code}`},
          updated_at = ${now}
      WHERE clinic_id = ${scope.clinicId}
        AND id = ${messageId}
        AND status = 'pending'
        AND deleted_at IS NULL
      RETURNING id
    `)
    return rows.length === 1
  },

  async markFailed(
    scope: DispatchScope,
    messageId: Id,
    failureCode: "ambiguous_timeout" | "exhausted_unavailable" | "rejected",
    now: Instant,
  ): Promise<boolean> {
    const rows = await scope.orm.execute(sql`
      UPDATE outbound_messages
      SET status = 'failed',
          failed_at = ${now},
          failure_code = ${failureCode},
          updated_at = ${now}
      WHERE clinic_id = ${scope.clinicId}
        AND id = ${messageId}
        AND status = 'pending'
        AND deleted_at IS NULL
      RETURNING id
    `)
    return rows.length === 1
  },

  async enqueueSmsFallback(
    scope: DispatchScope,
    source: ClaimedMessage,
    newId: Id,
    now: Instant,
  ): Promise<boolean> {
    const rows = await scope.orm.execute(sql`
      INSERT INTO outbound_messages (
        id, clinic_id, appointment_id, kind, channel, to_e164,
        status, idempotency_key, scheduled_at, created_at, updated_at
      ) VALUES (
        ${newId}, ${scope.clinicId}, ${source.appointmentId}, ${source.kind},
        'sms', ${source.toE164}, 'pending',
        ${source.idempotencyKey}, ${now}, ${now}, ${now}
      )
      ON CONFLICT (clinic_id, channel, idempotency_key) DO NOTHING
      RETURNING id
    `)
    return rows.length === 1
  },
}
