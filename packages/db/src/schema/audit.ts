import { desc, sql } from "drizzle-orm"
import {
  check,
  foreignKey,
  index,
  inet,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core"
import { clinics } from "./locations.ts"
import { memberships } from "./staff.ts"

export type AuditAction = "create" | "update" | "delete" | "status_change"

export const auditLog = pgTable(
  "audit_log",
  {
    id: uuid("id").primaryKey(),
    clinicId: uuid("clinic_id")
      .notNull()
      .references(() => clinics.id),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" })
      .notNull()
      .defaultNow(),
    actorId: uuid("actor_id"),
    entity: text("entity").notNull(),
    entityId: uuid("entity_id").notNull(),
    action: text("action").$type<AuditAction>().notNull(),
    diffJson: jsonb("diff_json")
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    ip: inet("ip"),
  },
  (table) => [
    unique("audit_log_clinic_id_id_key").on(table.clinicId, table.id),
    foreignKey({
      name: "audit_log_clinic_id_actor_id_fkey",
      columns: [table.clinicId, table.actorId],
      foreignColumns: [memberships.clinicId, memberships.userId],
    }),
    index("audit_log_clinic_id_actor_id_idx").on(table.clinicId, table.actorId),
    index("audit_log_entity_history_idx").on(
      table.clinicId,
      table.entity,
      table.entityId,
      desc(table.createdAt),
    ),
    check(
      "audit_log_action_ck",
      sql`${table.action} IN ('create', 'update', 'delete', 'status_change')`,
    ),
    check(
      "audit_log_diff_json_ck",
      sql`jsonb_typeof(${table.diffJson}) = 'object'`,
    ),
  ],
)
