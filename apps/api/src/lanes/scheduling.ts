import type { Hono } from "hono"
import type { HttpEnv } from "../lib/http.ts"
import { registerAppointmentRoutes } from "../modules/appointments/routes.ts"
import type { AuthSetup } from "../modules/auth/routes.ts"
import { appointmentDepositPort } from "../modules/booking/deposits.ts"
import { registerWaitingRoomRoutes } from "../modules/waiting-room/routes.ts"
import { registerWorkingHoursRoutes } from "../modules/working-hours/routes.ts"

type AppointmentSeams = {
  readonly clock?: () => Date
  readonly newId?: () => string
  readonly bookingCode?: () => string
}

export interface SchedulingDependencies {
  readonly localAttachmentStorage: boolean
  readonly attachmentRoot?: string
  // Present when auth is configured; scheduling routes need the same database
  // and config as the session guard.
  readonly auth?: AuthSetup
  // Fixture-only seams. Production composition leaves them undefined so the
  // registrars use their real clock, id and streaming defaults.
  readonly appointments?: AppointmentSeams
  readonly waitingRoom?: {
    readonly clock?: () => number
    readonly delay?: (ms: number, signal: AbortSignal) => Promise<void>
    readonly maxOpenStreams?: number
  }
  readonly workingHoursClock?: () => Date
}

// Registers the scheduling lane's HTTP routes: working hours, appointments and
// the waiting-room SSE stream. Without auth no tenant route can authenticate,
// so nothing is mounted.
export function registerScheduling(
  app: Hono<HttpEnv>,
  deps: SchedulingDependencies,
): void {
  const auth = deps.auth
  if (auth === undefined) return

  registerWorkingHoursRoutes(app, {
    database: auth.database,
    config: auth.config,
    ...(deps.workingHoursClock === undefined
      ? {}
      : { clock: deps.workingHoursClock }),
  })
  registerAppointmentRoutes(app, {
    database: auth.database,
    config: auth.config,
    // Always on: deposit rows bind staff even while online booking is off.
    deposits: appointmentDepositPort,
    ...(deps.appointments ?? {}),
  })
  registerWaitingRoomRoutes(app, {
    database: auth.database,
    config: auth.config,
    ...(deps.waitingRoom ?? {}),
  })
}
