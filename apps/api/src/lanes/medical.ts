import type { Hono } from "hono"
import type { HttpEnv } from "../lib/http.ts"
import type { AuthSetup } from "../modules/auth/routes.ts"
import { registerDrugRoutes } from "../modules/drugs/routes.ts"
import { registerIcdRoutes } from "../modules/icd/routes.ts"
import { registerPatientHealthRoutes } from "../modules/patient-health/routes.ts"
import { registerPrescriptionRoutes } from "../modules/prescriptions/routes.ts"
import { registerVisitRoutes } from "../modules/visits/routes.ts"

export interface MedicalDependencies {
  readonly localAttachmentStorage: boolean
  readonly attachmentRoot?: string
  // Medical routes need the database and auth config; without them nothing is mounted.
  readonly auth?: AuthSetup
}

// Mounts the medical APIs: ICD search, drug search, patient health, visits and prescriptions.
export function registerMedical(
  app: Hono<HttpEnv>,
  deps: MedicalDependencies,
): void {
  if (deps.auth === undefined) return
  const setup = { database: deps.auth.database, config: deps.auth.config }
  registerIcdRoutes(app, setup)
  registerDrugRoutes(app, setup)
  registerPatientHealthRoutes(app, setup)
  registerVisitRoutes(app, setup)
  registerPrescriptionRoutes(app, setup)
}
