import type { Hono } from "hono"
import type { HttpEnv } from "../lib/http.ts"
import { registerAuditHistoryRoutes } from "../modules/audit-history/routes.ts"
import type { AuthSetup } from "../modules/auth/routes.ts"
import { registerBookingSettingsRoutes } from "../modules/messaging/settings-routes.ts"
import { registerSettingsRoutes } from "../modules/settings/routes.ts"
import { registerInvitationAdminRoutes } from "../modules/staff-admin/managed-invites.ts"
import { registerStaffAdminRoutes } from "../modules/staff-admin/routes.ts"
import { registerStaffPasswordRoutes } from "../modules/staff-password/routes.ts"
import { registerWorkingHoursRoutes } from "../modules/working-hours/routes.ts"

export interface AdministrationDependencies {
  readonly auth?: AuthSetup | undefined
}

// Mounts settings, working hours, staff, invitations, passwords and audit
// history. Each needs the signed-in session and the database, so without auth
// the lane mounts nothing.
export function registerAdministration(
  app: Hono<HttpEnv>,
  deps: AdministrationDependencies,
): void {
  const auth = deps.auth
  if (auth === undefined) return
  const shared = { database: auth.database, config: auth.config }
  registerSettingsRoutes(app, shared)
  registerBookingSettingsRoutes(app, shared)
  registerWorkingHoursRoutes(app, shared)
  registerStaffAdminRoutes(app, shared)
  registerInvitationAdminRoutes(app, shared)
  registerStaffPasswordRoutes(app, {
    ...shared,
    ...(auth.trustedRelays === undefined
      ? {}
      : { trustedRelays: auth.trustedRelays }),
  })
  registerAuditHistoryRoutes(app, shared)
}
