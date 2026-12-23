import { isAbsolute } from "node:path"

export type RuntimeEnvironment = Readonly<Record<string, string | undefined>>

export type RuntimeConfig = {
  readonly port: number
  readonly trustedOrigin: string
  readonly authSecret: string
  readonly bootstrapToken?: string
  readonly attachmentRoot?: string
  readonly database:
    | { readonly mode: "pglite" }
    | { readonly mode: "postgres"; readonly url: string }
}

const DEFAULT_ORIGIN = "http://127.0.0.1:5173"
const DEFAULT_PORT = 3000

function readPort(value: string | undefined): number {
  if (value === undefined) return DEFAULT_PORT
  if (!/^[0-9]+$/.test(value)) {
    throw new Error("PORT must be a decimal integer from 1 to 65535")
  }
  const port = Number(value)
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
    throw new Error("PORT must be a decimal integer from 1 to 65535")
  }
  return port
}

function readOrigin(value: string | undefined): URL {
  const originValue = value ?? DEFAULT_ORIGIN
  let origin: URL
  try {
    origin = new URL(originValue)
  } catch {
    throw new Error("CLINIC_ORIGIN must be an absolute HTTP(S) origin")
  }
  if (
    !/^https?:\/\/[^/?#]+\/?$/i.test(originValue) ||
    (origin.protocol !== "http:" && origin.protocol !== "https:") ||
    origin.hostname === "" ||
    origin.username !== "" ||
    origin.password !== "" ||
    origin.pathname !== "/" ||
    origin.search !== "" ||
    origin.hash !== ""
  ) {
    throw new Error("CLINIC_ORIGIN must be an absolute HTTP(S) origin")
  }
  return origin
}

function readSecret(
  value: string | undefined,
  name: "CLINIC_AUTH_SECRET" | "CLINIC_BOOTSTRAP_TOKEN",
): string | undefined {
  if (value === undefined && name === "CLINIC_BOOTSTRAP_TOKEN") {
    return undefined
  }
  if (value === undefined || Array.from(value).length < 32) {
    throw new Error(`${name} must be at least 32 characters`)
  }
  return value
}

// Only the shape is checked here; the directory itself is checked at startup.
function readAttachmentRoot(value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  if (!isAbsolute(value)) {
    throw new Error("CLINIC_ATTACHMENT_ROOT must be an absolute path")
  }
  return value
}

function readDatabase(
  mode: string | undefined,
  databaseUrl: string | undefined,
  production: boolean,
): RuntimeConfig["database"] {
  const selectedMode = mode ?? (production ? "postgres" : "pglite")
  if (selectedMode !== "pglite" && selectedMode !== "postgres") {
    throw new Error("CLINIC_DB_MODE must be pglite or postgres")
  }
  if (production && selectedMode !== "postgres") {
    throw new Error("Production requires PostgreSQL mode")
  }
  if (selectedMode === "pglite") return { mode: "pglite" }
  if (databaseUrl === undefined || databaseUrl.length === 0) {
    throw new Error("CLINIC_DATABASE_URL is required for PostgreSQL mode")
  }

  let url: URL
  try {
    url = new URL(databaseUrl)
  } catch {
    throw new Error("CLINIC_DATABASE_URL must be a PostgreSQL URL")
  }
  if (
    (url.protocol !== "postgres:" && url.protocol !== "postgresql:") ||
    url.hostname === ""
  ) {
    throw new Error("CLINIC_DATABASE_URL must be a PostgreSQL URL")
  }
  return { mode: "postgres", url: databaseUrl }
}

export function readRuntimeConfig(env: RuntimeEnvironment): RuntimeConfig {
  const port = readPort(env.PORT)
  const origin = readOrigin(env.CLINIC_ORIGIN)
  const authSecret = readSecret(env.CLINIC_AUTH_SECRET, "CLINIC_AUTH_SECRET")
  if (authSecret === undefined) {
    throw new Error("CLINIC_AUTH_SECRET must be at least 32 characters")
  }
  const bootstrapToken = readSecret(
    env.CLINIC_BOOTSTRAP_TOKEN,
    "CLINIC_BOOTSTRAP_TOKEN",
  )
  if (env.NODE_ENV === "production" && origin.protocol !== "https:") {
    throw new Error("Production requires an HTTPS CLINIC_ORIGIN")
  }
  const database = readDatabase(
    env.CLINIC_DB_MODE,
    env.CLINIC_DATABASE_URL,
    env.NODE_ENV === "production",
  )
  const attachmentRoot = readAttachmentRoot(env.CLINIC_ATTACHMENT_ROOT)
  return {
    port,
    trustedOrigin: origin.origin,
    authSecret,
    ...(bootstrapToken === undefined ? {} : { bootstrapToken }),
    ...(attachmentRoot === undefined ? {} : { attachmentRoot }),
    database,
  }
}
