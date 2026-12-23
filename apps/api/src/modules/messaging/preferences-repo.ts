import type { Id, Instant, Mobile } from "@clinic-os/shared/base"
import { instantSchema } from "@clinic-os/shared/base"
import { sql } from "drizzle-orm"
import type { PgRemoteDatabase } from "drizzle-orm/pg-proxy"
import { z } from "zod"

export interface PreferenceScope {
  readonly clinicId: Id
  readonly orm: PgRemoteDatabase
}

export interface ReminderPreference {
  readonly optedIn: boolean
  readonly stoppedAt: Instant | null
}

export interface PreferenceUpsert {
  readonly id: Id
  readonly phoneE164: Mobile
  readonly verifiedAt: Instant
}

const preferenceRowSchema = z.strictObject({
  opted_in: z.boolean(),
  stopped_at: instantSchema.nullable(),
})

export interface PreferencesRepository {
  read(scope: PreferenceScope, phoneE164: Mobile): Promise<ReminderPreference>
  grantOptIn(scope: PreferenceScope, input: PreferenceUpsert): Promise<boolean>
  optOut(
    scope: PreferenceScope,
    id: Id,
    phoneE164: Mobile,
    stoppedAt: Instant,
  ): Promise<void>
}

export const preferencesRepository: PreferencesRepository = {
  async read(scope, phoneE164) {
    const rows = z.array(preferenceRowSchema).parse(
      await scope.orm.execute(sql`
        SELECT opted_in,
          CASE WHEN stopped_at IS NULL THEN NULL ELSE
            to_char(stopped_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
          END AS stopped_at
        FROM reminder_preferences
        WHERE clinic_id = ${scope.clinicId}
          AND phone_e164 = ${phoneE164}
          AND deleted_at IS NULL
        LIMIT 1
      `),
    )
    const row = rows[0]
    return row === undefined
      ? { optedIn: false, stoppedAt: null }
      : { optedIn: row.opted_in, stoppedAt: row.stopped_at }
  },

  async grantOptIn(scope, input) {
    const rows = await scope.orm.execute(sql`
      INSERT INTO reminder_preferences (
        id, clinic_id, phone_e164, opted_in, stopped_at, updated_at
      ) VALUES (
        ${input.id}, ${scope.clinicId}, ${input.phoneE164}, true, NULL, ${input.verifiedAt}
      )
      ON CONFLICT (clinic_id, phone_e164) DO UPDATE SET
        opted_in = true,
        stopped_at = NULL,
        updated_at = EXCLUDED.updated_at
      WHERE reminder_preferences.deleted_at IS NULL
        AND reminder_preferences.updated_at <= EXCLUDED.updated_at
        AND (
          reminder_preferences.stopped_at IS NULL
          OR reminder_preferences.stopped_at < ${input.verifiedAt}
        )
      RETURNING id
    `)
    return rows.length === 1
  },

  async optOut(scope, id, phoneE164, stoppedAt) {
    const rows = await scope.orm.execute(sql`
      INSERT INTO reminder_preferences (
        id, clinic_id, phone_e164, opted_in, stopped_at, updated_at
      ) VALUES (
        ${id}, ${scope.clinicId}, ${phoneE164}, false, ${stoppedAt}, ${stoppedAt}
      )
      ON CONFLICT (clinic_id, phone_e164) DO UPDATE SET
        opted_in = false,
        stopped_at = GREATEST(reminder_preferences.stopped_at, EXCLUDED.stopped_at),
        updated_at = GREATEST(reminder_preferences.updated_at, EXCLUDED.updated_at)
      WHERE reminder_preferences.deleted_at IS NULL
        AND reminder_preferences.updated_at <= EXCLUDED.updated_at
      RETURNING id
    `)
    if (rows.length === 0) return
    await scope.orm.execute(sql`
      UPDATE outbound_messages
      SET deleted_at = ${stoppedAt}, updated_at = ${stoppedAt}
      WHERE clinic_id = ${scope.clinicId}
        AND to_e164 = ${phoneE164}
        AND channel IN ('chat', 'sms')
        AND kind IN ('reminder_24h', 'reminder_2h')
        AND status = 'pending'
        AND deleted_at IS NULL
    `)
  },
}
