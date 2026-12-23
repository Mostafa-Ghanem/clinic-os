import {
  type Id,
  type Instant,
  idSchema,
  type Mobile,
  mobileSchema,
} from "@clinic-os/shared/base"
import { sql } from "drizzle-orm"
import type { PgRemoteDatabase } from "drizzle-orm/pg-proxy"
import { z } from "zod"
import type { Channel } from "./channels.ts"

export interface CallbackScope {
  readonly clinicId: Id
  readonly orm: PgRemoteDatabase
}

export interface CallbackMessageRow {
  readonly id: Id
  readonly appointmentId: Id | null
  readonly kind:
    | "phone_otp"
    | "booking_confirmation"
    | "reminder_24h"
    | "reminder_2h"
    | "follow_up"
  readonly channel: Channel
  readonly toE164: Mobile
  readonly status: "pending" | "sent" | "delivered" | "read" | "failed"
  readonly idempotencyKey: string
  readonly smsFallback: boolean
}

const rowSchema = z.strictObject({
  id: idSchema,
  appointment_id: idSchema.nullable(),
  kind: z.enum([
    "phone_otp",
    "booking_confirmation",
    "reminder_24h",
    "reminder_2h",
    "follow_up",
  ]),
  channel: z.enum(["chat", "sms"]),
  to_e164: mobileSchema,
  status: z.enum(["pending", "sent", "delivered", "read", "failed"]),
  idempotency_key: z.string(),
  sms_fallback: z.boolean(),
})

export const callbackRepository = {
  async findByProviderMessageId(
    scope: CallbackScope,
    providerMessageId: string,
    channel?: Channel,
  ): Promise<CallbackMessageRow | undefined> {
    const rows = z.array(rowSchema).parse(
      channel === undefined
        ? await scope.orm.execute(sql`
            SELECT
              m.id,
              m.appointment_id,
              m.kind,
              m.channel,
              m.to_e164,
              m.status,
              m.idempotency_key,
              c.sms_fallback
            FROM outbound_messages m
            JOIN clinics c ON c.id = m.clinic_id
            WHERE m.clinic_id = ${scope.clinicId}
              AND m.provider_msg_id = ${providerMessageId}
              AND m.deleted_at IS NULL
            LIMIT 1
            FOR UPDATE OF m
          `)
        : await scope.orm.execute(sql`
            SELECT
              m.id,
              m.appointment_id,
              m.kind,
              m.channel,
              m.to_e164,
              m.status,
              m.idempotency_key,
              c.sms_fallback
            FROM outbound_messages m
            JOIN clinics c ON c.id = m.clinic_id
            WHERE m.clinic_id = ${scope.clinicId}
              AND m.channel = ${channel}
              AND m.provider_msg_id = ${providerMessageId}
              AND m.deleted_at IS NULL
            LIMIT 1
            FOR UPDATE OF m
          `),
    )
    const row = rows[0]
    if (row === undefined) return undefined
    return {
      id: row.id,
      appointmentId: row.appointment_id,
      kind: row.kind,
      channel: row.channel,
      toE164: row.to_e164,
      status: row.status,
      idempotencyKey: row.idempotency_key,
      smsFallback: row.sms_fallback,
    }
  },

  async advanceStatus(
    scope: CallbackScope,
    messageId: Id,
    nextStatus: "delivered" | "read" | "failed",
    at: Instant,
  ): Promise<boolean> {
    if (nextStatus === "delivered") {
      const rows = await scope.orm.execute(sql`
        UPDATE outbound_messages
        SET status = 'delivered', updated_at = ${at}
        WHERE clinic_id = ${scope.clinicId}
          AND id = ${messageId}
          AND status = 'sent'
          AND deleted_at IS NULL
        RETURNING id
      `)
      return rows.length === 1
    }
    if (nextStatus === "read") {
      const rows = await scope.orm.execute(sql`
        UPDATE outbound_messages
        SET status = 'read', updated_at = ${at}
        WHERE clinic_id = ${scope.clinicId}
          AND id = ${messageId}
          AND status IN ('sent', 'delivered')
          AND deleted_at IS NULL
        RETURNING id
      `)
      return rows.length === 1
    }
    const rows = await scope.orm.execute(sql`
      UPDATE outbound_messages
      SET status = 'failed',
          failed_at = ${at},
          failure_code = 'provider_failed',
          updated_at = ${at}
      WHERE clinic_id = ${scope.clinicId}
        AND id = ${messageId}
        AND status IN ('pending', 'sent')
        AND deleted_at IS NULL
      RETURNING id
    `)
    return rows.length === 1
  },

  async enqueueSmsFallback(
    scope: CallbackScope,
    source: CallbackMessageRow,
    newId: Id,
    at: Instant,
  ): Promise<boolean> {
    if (
      source.appointmentId === null ||
      source.channel !== "chat" ||
      !source.smsFallback ||
      source.kind === "phone_otp"
    ) {
      return false
    }
    const rows = await scope.orm.execute(sql`
      INSERT INTO outbound_messages (
        id, clinic_id, appointment_id, kind, channel, to_e164,
        status, idempotency_key, scheduled_at, created_at, updated_at
      ) VALUES (
        ${newId}, ${scope.clinicId}, ${source.appointmentId}, ${source.kind},
        'sms', ${source.toE164}, 'pending',
        ${source.idempotencyKey}, ${at}, ${at}, ${at}
      )
      ON CONFLICT (clinic_id, channel, idempotency_key) DO NOTHING
      RETURNING id
    `)
    return rows.length === 1
  },
}
