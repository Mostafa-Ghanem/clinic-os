import { resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { serve } from "@hono/node-server"
import { createApp } from "./app.ts"

function resolvePort(value: string | undefined): number {
  if (value === undefined) return 3000
  if (!/^[0-9]+$/.test(value)) {
    throw new Error("PORT must be a decimal integer from 1 to 65535")
  }
  const port = Number(value)
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
    throw new Error("PORT must be a decimal integer from 1 to 65535")
  }
  return port
}

function startServer(): void {
  const app = createApp({
    logger: (record) => console.log(JSON.stringify(record)),
  })
  const server = serve({
    fetch: app.fetch,
    hostname: "127.0.0.1",
    port: resolvePort(process.env.PORT),
  })
  let closing = false
  const shutdown = () => {
    if (closing) return
    closing = true
    server.close()
  }
  process.once("SIGINT", shutdown)
  process.once("SIGTERM", shutdown)
}

const entry = process.argv[1]
if (
  entry !== undefined &&
  pathToFileURL(resolve(entry)).href === import.meta.url
) {
  startServer()
}
