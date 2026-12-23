import { Hono } from "hono"
import {
  type AdministrationDependencies,
  registerAdministration,
} from "./lanes/administration.ts"
import { type BillingDependencies, registerBilling } from "./lanes/billing.ts"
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
} from "./lib/http.ts"
import { type AuthSetup, mountAuthRoutes } from "./modules/auth/routes.ts"
import {
  type BookingSetup,
  mountBookingRoutes,
} from "./modules/booking/routes.ts"
import {
  mountServiceRoutes,
  type ServicesSetup,
} from "./modules/services/routes.ts"

export type {
  AdministrationDependencies,
  BillingDependencies,
  MedicalDependencies,
  PatientsDependencies,
  SchedulingDependencies,
}
export {
  registerAdministration,
  registerBilling,
  registerMedical,
  registerPatients,
  registerScheduling,
}

export interface FeatureDependencies {
  readonly auth?: AuthSetup
  readonly services?: ServicesSetup
  readonly localAttachmentStorage: boolean
  readonly attachmentRoot?: string
}

export interface AppDependencies {
  readonly logger: RequestLogger
  readonly auth?: AuthSetup
  readonly booking?: BookingSetup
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
}

export function createApp({
  logger,
  auth,
  booking,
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
  app.onError(onError)
  app.notFound(notFound)
  app.get("/health", (context) => context.json({ data: { status: "ok" } }))
  if (auth !== undefined) mountAuthRoutes(app, auth)
  if (booking !== undefined) mountBookingRoutes(app, booking)
  if (services !== undefined) mountServiceRoutes(app, services)

  const deps: FeatureDependencies = {
    ...(auth === undefined ? {} : { auth }),
    ...(services === undefined ? {} : { services }),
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
