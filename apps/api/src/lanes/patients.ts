import { fileURLToPath } from "node:url"
import type { Hono } from "hono"
import type { HttpEnv } from "../lib/http.ts"
import { openLocalPrivateStorage } from "../modules/attachments/local-storage.ts"
import { registerAttachmentRoutes } from "../modules/attachments/routes.ts"
import {
  createFakePrivateStorage,
  type PrivateStorage,
} from "../modules/attachments/storage.ts"
import type { AuthSetup } from "../modules/auth/routes.ts"
import { registerPhoneMatchRoutes } from "../modules/booking/phone-matches.ts"
import { registerConsentRoutes } from "../modules/consents/routes.ts"
import { registerPatientHealthRoutes } from "../modules/patient-health/routes.ts"
import { registerPatientRoutes } from "../modules/patients/routes.ts"

export interface PatientsDependencies {
  readonly localAttachmentStorage: boolean
  readonly attachmentRoot?: string
  readonly auth?: AuthSetup
}

// The disk adapter validates its directory asynchronously. index.ts already
// fails startup on an insecure root; this wrapper keeps the lane synchronous
// and lets the first use wait on the same check.
function diskStorage(root: string): PrivateStorage {
  const ready = openLocalPrivateStorage({
    root,
    reservedRoots: [fileURLToPath(new URL("../../../web/", import.meta.url))],
  })
  ready.catch(() => undefined)
  return {
    put: async (key, bytes) => (await ready).put(key, bytes),
    get: async (key) => (await ready).get(key),
    remove: async (key) => (await ready).remove(key),
  }
}

// Once per app. A configured root wins; the fake is for synthetic local tests only.
function attachmentStorageFor(
  deps: PatientsDependencies,
): PrivateStorage | undefined {
  if (deps.attachmentRoot !== undefined) return diskStorage(deps.attachmentRoot)
  if (deps.localAttachmentStorage) return createFakePrivateStorage()
  return undefined
}

// Without auth there is no database, so the patient lane stays unmounted.
export function registerPatients(
  app: Hono<HttpEnv>,
  deps: PatientsDependencies,
): void {
  if (deps.auth === undefined) return
  const shared = { database: deps.auth.database, config: deps.auth.config }
  registerPatientRoutes(app, shared)
  registerPhoneMatchRoutes(app, shared)
  registerConsentRoutes(app, shared)
  registerPatientHealthRoutes(app, shared)
  registerAttachmentRoutes(app, shared, attachmentStorageFor(deps))
}
