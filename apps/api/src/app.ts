import { Hono } from "hono"
import {
  type HttpEnv,
  notFound,
  onError,
  type RequestLogger,
  requestContext,
} from "./lib/http.ts"

export function createApp({
  logger,
}: {
  logger: RequestLogger
}): Hono<HttpEnv> {
  const app = new Hono<HttpEnv>()
  app.use(
    "*",
    requestContext(logger, undefined, () => performance.now()),
  )
  app.onError(onError)
  app.notFound(notFound)
  app.get("/health", (context) => context.json({ data: { status: "ok" } }))
  return app
}
