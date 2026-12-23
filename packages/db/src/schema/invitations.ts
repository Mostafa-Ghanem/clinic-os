import { desc, sql } from "drizzle-orm"
import {
  boolean,
  check,
  customType,
  foreignKey,
  index,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core"
import { clinics } from "./locations.ts"
import { memberships } from "./staff.ts"

export type InvitationRole =
  "doctor" | "secretary" | "nurse" | "accountant" | "branch_manager"

const bytea = customType<{
  data: Buffer
  driverData: Buffer | Uint8Array | string
}>({
  dataType() {
    return "bytea"
  },
  toDriver(value) {
    return value
  },
  fromDriver(value) {
    if (Buffer.isBuffer(value)) {
      return value
    }
    if (value instanceof Uint8Array) {
      return Buffer.from(value)
    }
    if (typeof value === "string") {
      return value.startsWith("\\x")
        ? Buffer.from(value.slice(2), "hex")
        : Buffer.from(value, "hex")
    }
    throw new Error("Unsupported bytea driver value")
  },
})

export const staffInvitations = pgTable(
  "staff_invitations",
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
    invitedBy: uuid("invited_by").notNull(),
    email: text("email").notNull(),
    role: text("role").$type<InvitationRole>().notNull(),
    tokenDigest: bytea("token_digest").notNull(),
    expiresAt: timestamp("expires_at", {
      withTimezone: true,
      mode: "string",
    }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true, mode: "string" }),
    revokedAt: timestamp("revoked_at", { withTimezone: true, mode: "string" }),
    managed: boolean("managed").notNull().default(false),
  },
  (table) => [
    unique("staff_invitations_clinic_id_id_key").on(table.clinicId, table.id),
    unique("staff_invitations_clinic_id_token_digest_key").on(
      table.clinicId,
      table.tokenDigest,
    ),
    foreignKey({
      name: "staff_invitations_clinic_id_invited_by_fkey",
      columns: [table.clinicId, table.invitedBy],
      foreignColumns: [memberships.clinicId, memberships.userId],
    }),
    index("staff_invitations_clinic_id_invited_by_idx").on(
      table.clinicId,
      table.invitedBy,
    ),
    index("staff_invitations_email_lookup_idx").on(
      table.clinicId,
      table.email,
      desc(table.createdAt),
    ),
    check(
      "staff_invitations_email_ck",
      sql`${table.email} = lower(btrim(${table.email})) AND char_length(${table.email}) BETWEEN 3 AND 254`,
    ),
    check(
      "staff_invitations_role_ck",
      sql`${table.role} IN ('doctor', 'secretary', 'nurse', 'accountant', 'branch_manager')`,
    ),
    check(
      "staff_invitations_token_digest_ck",
      sql`octet_length(${table.tokenDigest}) = 32`,
    ),
    check(
      "staff_invitations_expires_at_ck",
      sql`${table.expiresAt} > ${table.createdAt}`,
    ),
    check(
      "staff_invitations_used_revoked_ck",
      sql`(${table.usedAt} IS NULL OR ${table.revokedAt} IS NULL) AND (${table.usedAt} IS NULL OR ${table.usedAt} >= ${table.createdAt}) AND (${table.revokedAt} IS NULL OR ${table.revokedAt} >= ${table.createdAt})`,
    ),
  ],
)
