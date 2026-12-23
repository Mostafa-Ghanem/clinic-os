import { Hono } from "hono"
import {
  type HttpEnv,
  notFound,
  onError,
  type RequestLogger,
  requestContext,
} from "./lib/http.ts"
import { type AuthSetup, mountAuthRoutes } from "./modules/auth/routes.ts"

export interface AppDependencies {
  readonly logger: RequestLogger
  readonly auth?: AuthSetup
}

export function createApp({ logger, auth }: AppDependencies): Hono<HttpEnv> {
  const app = new Hono<HttpEnv>()
  app.use(
    "*",
    requestContext(logger, undefined, () => performance.now()),
  )
  app.onError(onError)
  app.notFound(notFound)
  app.get("/health", (context) => context.json({ data: { status: "ok" } }))
  if (auth !== undefined) mountAuthRoutes(app, auth)
  return app
}
