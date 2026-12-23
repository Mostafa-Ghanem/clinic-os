import type { Database } from "@clinic-os/db/db"
import type { Context } from "hono"
import type { HttpEnv } from "../../lib/http.ts"
import {
  enforcePublicLimit,
  resolveBookingClientAddress,
} from "../booking/limits.ts"
import { socketPeer } from "../booking/routes.ts"

export const PATIENT_LINK_BODY_BYTES = 16 * 1024

export interface PatientLinkLimitSetup {
  readonly database: Database
  readonly secret: string
  readonly trustedRelays?: ReadonlySet<string>
  readonly clock: () => Date
}

export async function limitPatientLink(
  setup: PatientLinkLimitSetup,
  context: Context<HttpEnv>,
): Promise<void> {
  await enforcePublicLimit(setup.database, {
    operation: "patient-link",
    secret: setup.secret,
    client: resolveBookingClientAddress(
      socketPeer(context.env),
      context.req.raw.headers,
      setup.trustedRelays,
    ),
    nowMs: setup.clock().getTime(),
  })
}
