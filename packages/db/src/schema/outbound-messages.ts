import { sql } from "drizzle-orm"
import {
  check,
  foreignKey,
  index,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core"
import { bookingPhoneChallenges } from "./booking-phone-challenges.ts"
import { clinics } from "./locations.ts"
import { messageTemplates } from "./message-templates.ts"
import { appointments } from "./scheduling.ts"

export const outboundMessages = pgTable(
  "outbound_messages",
  {
    id: uuid("id").primaryKey(),
    clinicId: uuid("clinic_id")
      .notNull()
      .references(() => clinics.id),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" })
      .notNull()
      .defaultNow(),
    deletedAt: timestamp("deleted_at", { withTimezone: true, mode: "string" }),
    appointmentId: uuid("appointment_id"),
    phoneChallengeId: uuid("phone_challenge_id"),
    templateId: uuid("template_id"),
    kind: text("kind")
      .$type<
        | "phone_otp"
        | "booking_confirmation"
        | "reminder_24h"
        | "reminder_2h"
        | "follow_up"
      >()
      .notNull(),
    channel: text("channel").$type<"chat" | "sms">().notNull(),
    toE164: text("to_e164").notNull(),
    status: text("status")
      .$type<"pending" | "sent" | "delivered" | "read" | "failed">()
      .notNull()
      .default("pending"),
    providerMsgId: text("provider_msg_id"),
    replyText: text("reply_text"),
    idempotencyKey: text("idempotency_key").notNull(),
    scheduledAt: timestamp("scheduled_at", {
      withTimezone: true,
      mode: "string",
    }).notNull(),
    sentAt: timestamp("sent_at", { withTimezone: true, mode: "string" }),
    failedAt: timestamp("failed_at", { withTimezone: true, mode: "string" }),
    failureCode: text("failure_code"),
  },
  (t) => [
    unique("outbound_messages_clinic_id_id_key").on(t.clinicId, t.id),
    unique("outbound_messages_clinic_id_channel_idempotency_key_key").on(
      t.clinicId,
      t.channel,
      t.idempotencyKey,
    ),
    uniqueIndex("outbound_messages_provider_uq")
      .on(t.clinicId, t.channel, t.providerMsgId)
      .where(sql`${t.providerMsgId} IS NOT NULL`),
    index("outbound_messages_pending_idx")
      .on(t.clinicId, t.status, t.scheduledAt)
      .where(sql`${t.deletedAt} IS NULL`),
    index("outbound_messages_appointment_fk_idx").on(
      t.clinicId,
      t.appointmentId,
    ),
    index("outbound_messages_challenge_fk_idx").on(
      t.clinicId,
      t.phoneChallengeId,
    ),
    index("outbound_messages_template_fk_idx").on(t.clinicId, t.templateId),
    foreignKey({
      name: "outbound_messages_appointment_fkey",
      columns: [t.clinicId, t.appointmentId],
      foreignColumns: [appointments.clinicId, appointments.id],
    }),
    foreignKey({
      name: "outbound_messages_challenge_fkey",
      columns: [t.clinicId, t.phoneChallengeId],
      foreignColumns: [
        bookingPhoneChallenges.clinicId,
        bookingPhoneChallenges.id,
      ],
    }),
    foreignKey({
      name: "outbound_messages_template_fkey",
      columns: [t.clinicId, t.templateId],
      foreignColumns: [messageTemplates.clinicId, messageTemplates.id],
    }),
    check(
      "outbound_messages_kind_ck",
      sql`${t.kind} IN ('phone_otp','booking_confirmation','reminder_24h','reminder_2h','follow_up')`,
    ),
    check("outbound_messages_channel_ck", sql`${t.channel} IN ('chat','sms')`),
    check(
      "outbound_messages_phone_ck",
      sql`${t.toE164} ~ '^[+]20(10|11|12|15)[0-9]{8}$'`,
    ),
    check(
      "outbound_messages_status_ck",
      sql`${t.status} IN ('pending','sent','delivered','read','failed')`,
    ),
    check(
      "outbound_messages_shape_ck",
      sql`(${t.kind} = 'phone_otp' AND ${t.phoneChallengeId} IS NOT NULL AND ${t.appointmentId} IS NULL AND ${t.templateId} IS NULL) OR (${t.kind} <> 'phone_otp' AND ${t.appointmentId} IS NOT NULL AND ${t.phoneChallengeId} IS NULL)`,
    ),
  ],
)
