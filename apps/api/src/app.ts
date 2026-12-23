import { Hono } from "hono"
import {
  type HttpEnv,
  notFound,
  onError,
  type RequestLogger,
  requestContext,
} from "./lib/http.ts"
import { type AuthSetup, mountAuthRoutes } from "./modules/auth/routes.ts"
import {
  mountServiceRoutes,
  type ServicesSetup,
} from "./modules/services/routes.ts"

export interface AppDependencies {
  readonly logger: RequestLogger
  readonly auth?: AuthSetup
  readonly services?: ServicesSetup
}

export function createApp({
  logger,
  auth,
  services,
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
  if (services !== undefined) mountServiceRoutes(app, services)
  return app
}
