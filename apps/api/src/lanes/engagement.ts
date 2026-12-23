import type { Hono } from "hono"
import type { HttpEnv } from "../lib/http.ts"
import type { AuthSetup } from "../modules/auth/routes.ts"
import type { BookingPorts } from "../modules/booking/booking-service.ts"
import { registerNumbersRoutes } from "../modules/numbers/routes.ts"
import { registerPrevisitRoutes } from "../modules/previsit/routes.ts"
import { registerWaitlistRoutes } from "../modules/waitlist/routes.ts"

export interface EngagementDependencies {
  readonly auth?: AuthSetup | undefined
  readonly bookingPorts?: BookingPorts | undefined
}

// Pre-visit forms, the waiting list and clinic numbers. The patient-facing
// routes need the same database and secret as staff auth.
export function registerEngagement(
  app: Hono<HttpEnv>,
  deps: EngagementDependencies,
): void {
  const auth = deps.auth
  if (auth === undefined) return
  const shared = {
    database: auth.database,
    config: auth.config,
    ...(auth.trustedRelays === undefined
      ? {}
      : { trustedRelays: auth.trustedRelays }),
  }
  registerPrevisitRoutes(app, shared)
  const reserveDeposit = deps.bookingPorts?.reserveDeposit
  registerWaitlistRoutes(app, {
    ...shared,
    ...(reserveDeposit === undefined ? {} : { reserveDeposit }),
  })
  registerNumbersRoutes(app, shared)
}
