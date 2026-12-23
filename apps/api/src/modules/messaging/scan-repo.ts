import {
  type Id,
  type Instant,
  idSchema,
  instantSchema,
} from "@clinic-os/shared/base"
import { sql } from "drizzle-orm"
import type { PgRemoteDatabase } from "drizzle-orm/pg-proxy"
import { z } from "zod"
import type { ClinicMessagingSettings } from "./outbox-service.ts"

export interface ScanScope {
  readonly clinicId: Id
  readonly orm: PgRemoteDatabase
}

const settingsRowSchema = z.strictObject({
  reminders_enabled: z.boolean(),
  reminder_channel: z.enum(["chat", "sms"]),
})

const idRowSchema = z.strictObject({ id: idSchema })

function clampLimit(limit: number): number {
  return Math.max(1, Math.min(Math.trunc(limit), 500))
}

export const scanRepository = {
  async readClinicMessagingSettings(
    scope: ScanScope,
  ): Promise<ClinicMessagingSettings | undefined> {
    const rows = z.array(settingsRowSchema).parse(
      await scope.orm.execute(sql`
        SELECT reminders_enabled, reminder_channel
        FROM clinics
        WHERE id = ${scope.clinicId}
        LIMIT 1
      `),
    )
    const row = rows[0]
    if (row === undefined) return undefined
    return {
      remindersEnabled: row.reminders_enabled,
      reminderChannel: row.reminder_channel,
    }
  },

  async listDueOutboundPage(
    scope: ScanScope,
    input: {
      readonly afterId: Id | null
      readonly limit: number
      readonly now: Instant
    },
  ): Promise<{
    readonly messageIds: readonly Id[]
    readonly nextCursor: Id | null
  }> {
    instantSchema.parse(input.now)
    const pageSize = clampLimit(input.limit)
    const rows = z.array(idRowSchema).parse(
      input.afterId === null
        ? await scope.orm.execute(sql`
            SELECT id
            FROM outbound_messages
            WHERE clinic_id = ${scope.clinicId}
              AND kind IN ('booking_confirmation', 'reminder_24h', 'reminder_2h')
              AND status = 'pending'
              AND deleted_at IS NULL
              AND scheduled_at <= ${input.now}
            ORDER BY id ASC
            LIMIT ${pageSize + 1}
          `)
        : await scope.orm.execute(sql`
            SELECT id
            FROM outbound_messages
            WHERE clinic_id = ${scope.clinicId}
              AND kind IN ('booking_confirmation', 'reminder_24h', 'reminder_2h')
              AND status = 'pending'
              AND deleted_at IS NULL
              AND scheduled_at <= ${input.now}
              AND id > ${input.afterId}
            ORDER BY id ASC
            LIMIT ${pageSize + 1}
          `),
    )
    const messageIds = rows.slice(0, pageSize).map((row) => row.id)
    const nextCursor =
      rows.length > pageSize
        ? (messageIds[messageIds.length - 1] ?? null)
        : null
    return { messageIds, nextCursor }
  },
}
