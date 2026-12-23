import { Hono } from "hono"
import {
  type AdministrationDependencies,
  registerAdministration,
} from "./lanes/administration.ts"
import { type BillingDependencies, registerBilling } from "./lanes/billing.ts"
import {
  type BookingLaneDependencies,
  registerBooking,
} from "./lanes/booking.ts"
import {
  type EngagementDependencies,
  registerEngagement,
} from "./lanes/engagement.ts"
import { type MedicalDependencies, registerMedical } from "./lanes/medical.ts"
import {
  type PatientsDependencies,
  registerPatients,
} from "./lanes/patients.ts"
import {
  registerScheduling,
  type SchedulingDependencies,
} from "./lanes/scheduling.ts"
import {
  type HttpEnv,
  notFound,
  onError,
  type RequestLogger,
  requestContext,
  safeHeaders,
} from "./lib/http.ts"
import { centralOriginGuard } from "./lib/origin.ts"
import { type AuthSetup, mountAuthRoutes } from "./modules/auth/routes.ts"
import type { BookingPorts } from "./modules/booking/booking-service.ts"
import type { BookingSetup } from "./modules/booking/routes.ts"
import type { CallbackRoutesSetup } from "./modules/messaging/callback-routes.ts"
import {
  mountServiceRoutes,
  type ServicesSetup,
} from "./modules/services/routes.ts"

export type {
  AdministrationDependencies,
  BillingDependencies,
  BookingLaneDependencies,
  EngagementDependencies,
  MedicalDependencies,
  PatientsDependencies,
  SchedulingDependencies,
}
export {
  registerAdministration,
  registerBilling,
  registerBooking,
  registerEngagement,
  registerMedical,
  registerPatients,
  registerScheduling,
}

export interface FeatureDependencies {
  readonly auth?: AuthSetup
  readonly services?: ServicesSetup
  readonly localAttachmentStorage: boolean
  readonly attachmentRoot?: string
  // Lets other booking paths request deposits the way online booking does.
  readonly bookingPorts?: BookingPorts
}

export interface AppDependencies {
  readonly logger: RequestLogger
  readonly auth?: AuthSetup
  readonly booking?: BookingSetup
  readonly messagingCallbacks?: CallbackRoutesSetup
  readonly services?: ServicesSetup
  readonly localAttachmentStorage?: boolean
  readonly attachmentRoot?: string
  // Test seam: when supplied it replaces the default lane composition.
  readonly mountFeatures?: (
    app: Hono<HttpEnv>,
    deps: FeatureDependencies,
  ) => void
}

function composeLanes(app: Hono<HttpEnv>, deps: FeatureDependencies): void {
  registerPatients(app, deps)
  registerScheduling(app, deps)
  registerMedical(app, deps)
  registerBilling(app, deps)
  registerAdministration(app, deps)
  registerEngagement(app, deps)
}

export function createApp({
  logger,
  auth,
  booking,
  messagingCallbacks,
  services,
  localAttachmentStorage = false,
  attachmentRoot,
  mountFeatures,
}: AppDependencies): Hono<HttpEnv> {
  const app = new Hono<HttpEnv>()
  app.use(
    "*",
    requestContext(logger, undefined, () => performance.now()),
  )
  app.use(
    "*",
    safeHeaders(auth?.config.trustedOrigin.startsWith("https:") ?? false),
  )
  app.onError(onError)
  app.notFound(notFound)
  if (auth !== undefined) {
    app.use("*", centralOriginGuard(auth.config.trustedOrigin))
  }
  app.get("/health", (context) => context.json({ data: { status: "ok" } }))
  if (auth !== undefined) mountAuthRoutes(app, auth)
  registerBooking(app, {
    ...(booking === undefined ? {} : { booking }),
    ...(messagingCallbacks === undefined
      ? {}
      : { callbacks: messagingCallbacks }),
  })
  if (services !== undefined) mountServiceRoutes(app, services)

  const deps: FeatureDependencies = {
    ...(auth === undefined ? {} : { auth }),
    ...(services === undefined ? {} : { services }),
    ...(booking?.bookingPorts === undefined
      ? {}
      : { bookingPorts: booking.bookingPorts }),
    localAttachmentStorage,
    ...(attachmentRoot === undefined ? {} : { attachmentRoot }),
  }
  if (mountFeatures !== undefined) {
    mountFeatures(app, deps)
  } else if (auth !== undefined) {
    composeLanes(app, deps)
  }
  return app
}
