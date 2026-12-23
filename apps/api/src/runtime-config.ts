import { isAbsolute } from "node:path"
import { type Id, idSchema } from "@clinic-os/shared/base"

export type RuntimeEnvironment = Readonly<Record<string, string | undefined>>

export type BookingRuntimeConfig = {
  readonly enabled: true
  readonly secret: string
  readonly otpSecret: string
  readonly syntheticMode: boolean
  readonly depositEnabled: boolean
  readonly callbackSecret?: string
  readonly clinicIds: readonly Id[]
  readonly queue?: {
    readonly connectionString: string
    readonly schema: string
  }
}

export type RuntimeConfig = {
  readonly port: number
  readonly trustedOrigin: string
  readonly authSecret: string
  readonly bootstrapToken?: string
  readonly attachmentRoot?: string
  readonly booking?: BookingRuntimeConfig
  readonly nodeEnv: "production" | "development" | "test" | "unset"
  readonly database:
    | { readonly mode: "pglite"; readonly dataDir?: string }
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
  name:
    | "CLINIC_AUTH_SECRET"
    | "CLINIC_BOOTSTRAP_TOKEN"
    | "CLINIC_BOOKING_SECRET"
    | "CLINIC_BOOKING_OTP_SECRET"
    | "CLINIC_CALLBACK_SECRET",
): string | undefined {
  if (
    value === undefined &&
    (name === "CLINIC_BOOTSTRAP_TOKEN" || name === "CLINIC_CALLBACK_SECRET")
  ) {
    return undefined
  }
  if (value === undefined || Array.from(value).length < 32) {
    throw new Error(`${name} must be at least 32 characters`)
  }
  return value
}

const QUEUE_SCHEMA_RE = /^[a-z][a-z0-9_]{0,62}$/

function readBoolean(value: string | undefined, name: string): boolean {
  if (value === undefined || value === "false") return false
  if (value === "true") return true
  throw new Error(`${name} must be true or false`)
}

function readClinicIds(value: string | undefined): readonly Id[] {
  if (value === undefined || value.trim() === "") return []
  const ids: Id[] = []
  for (const raw of value.split(",")) {
    const trimmed = raw.trim()
    const parsed = idSchema.safeParse(trimmed)
    if (!parsed.success) {
      throw new Error("CLINIC_MESSAGING_CLINIC_IDS must contain valid UUIDs")
    }
    ids.push(parsed.data)
  }
  return ids
}

function readNodeEnv(value: string | undefined): RuntimeConfig["nodeEnv"] {
  if (value === undefined || value === "") return "unset"
  if (value === "production" || value === "development" || value === "test") {
    return value
  }
  throw new Error("NODE_ENV must be production, development, or test")
}

// Catches placeholders, not weak randomness: a value is refused when it has
// very few different characters or only repeats a shorter one.
function assertUnpredictable(name: string, value: string | undefined): void {
  if (value === undefined) return
  if (new Set(value).size < 8 || /^(.+?)\1+$/su.test(value)) {
    throw new Error(`${name} is too predictable; generate a random value`)
  }
}

function assertDistinctSecrets(
  entries: ReadonlyArray<readonly [string, string | undefined]>,
): void {
  const seen = new Map<string, string>()
  for (const [name, value] of entries) {
    if (value === undefined) continue
    const existing = seen.get(value)
    if (existing !== undefined) {
      throw new Error(`${name} must differ from ${existing}`)
    }
    seen.set(value, name)
  }
}

function readQueue(
  env: RuntimeEnvironment,
  database: RuntimeConfig["database"],
  production: boolean,
): BookingRuntimeConfig["queue"] {
  const value = env.CLINIC_QUEUE_DATABASE_URL
  if (value === undefined) return undefined
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error("CLINIC_QUEUE_DATABASE_URL must be a PostgreSQL URL")
  }
  if (
    (url.protocol !== "postgres:" && url.protocol !== "postgresql:") ||
    url.hostname === ""
  ) {
    throw new Error("CLINIC_QUEUE_DATABASE_URL must be a PostgreSQL URL")
  }
  if (database.mode === "postgres" && url.href === new URL(database.url).href) {
    throw new Error(
      "CLINIC_QUEUE_DATABASE_URL must not reuse CLINIC_DATABASE_URL",
    )
  }
  if (production) assertVerifiedConnection("CLINIC_QUEUE_DATABASE_URL", url)
  const schema = env.CLINIC_QUEUE_SCHEMA ?? "clinic_queue"
  if (!QUEUE_SCHEMA_RE.test(schema)) {
    throw new Error("CLINIC_QUEUE_SCHEMA must be a valid SQL identifier")
  }
  return { connectionString: value, schema }
}

function readBookingConfig(
  env: RuntimeEnvironment,
  database: RuntimeConfig["database"],
  production: boolean,
  httpsOrigin: boolean,
): BookingRuntimeConfig | undefined {
  // Checked even while booking is off, so an unsafe URL cannot wait unnoticed.
  const queue = readQueue(env, database, production)
  const syntheticMode = readBoolean(
    env.CLINIC_SYNTHETIC_MODE,
    "CLINIC_SYNTHETIC_MODE",
  )
  if (production && syntheticMode) {
    throw new Error("Production refuses CLINIC_SYNTHETIC_MODE")
  }
  if (httpsOrigin && syntheticMode) {
    throw new Error("HTTPS origin refuses CLINIC_SYNTHETIC_MODE")
  }
  const enabled = readBoolean(
    env.CLINIC_BOOKING_ENABLED,
    "CLINIC_BOOKING_ENABLED",
  )
  if (!enabled) return undefined
  if (production && !syntheticMode) {
    throw new Error(
      "Production booking requires live messaging and payment providers",
    )
  }

  const secret = readSecret(env.CLINIC_BOOKING_SECRET, "CLINIC_BOOKING_SECRET")
  const otpSecret = readSecret(
    env.CLINIC_BOOKING_OTP_SECRET,
    "CLINIC_BOOKING_OTP_SECRET",
  )
  if (secret === undefined) {
    throw new Error("CLINIC_BOOKING_SECRET must be at least 32 characters")
  }
  if (otpSecret === undefined) {
    throw new Error("CLINIC_BOOKING_OTP_SECRET must be at least 32 characters")
  }
  const callbackSecret = readSecret(
    env.CLINIC_CALLBACK_SECRET,
    "CLINIC_CALLBACK_SECRET",
  )
  const depositEnabled = readBoolean(
    env.CLINIC_DEPOSIT_ENABLED,
    "CLINIC_DEPOSIT_ENABLED",
  )
  const clinicIds = readClinicIds(env.CLINIC_MESSAGING_CLINIC_IDS)

  return {
    enabled: true,
    secret,
    otpSecret,
    syntheticMode,
    depositEnabled,
    ...(callbackSecret === undefined ? {} : { callbackSecret }),
    clinicIds,
    ...(queue === undefined ? {} : { queue }),
  }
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
  dataDir: string | undefined,
): RuntimeConfig["database"] {
  const selectedMode = mode ?? (production ? "postgres" : "pglite")
  if (selectedMode !== "pglite" && selectedMode !== "postgres") {
    throw new Error("CLINIC_DB_MODE must be pglite or postgres")
  }
  if (production && selectedMode !== "postgres") {
    throw new Error("Production requires PostgreSQL mode")
  }
  if (selectedMode === "pglite") {
    if (dataDir === undefined) return { mode: "pglite" }
    if (!isAbsolute(dataDir)) {
      throw new Error("CLINIC_PGLITE_DIR must be an absolute path")
    }
    return { mode: "pglite", dataDir }
  }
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
  if (production) assertVerifiedConnection("CLINIC_DATABASE_URL", url)
  return { mode: "postgres", url: databaseUrl }
}

// Clinical data must not cross a network unless the server is authenticated.
// These query parameters can override the host or TLS settings checked here.
function assertVerifiedConnection(variable: string, url: URL): void {
  for (const name of ["host", "hostaddr", "ssl", "uselibpqcompat"]) {
    if (url.searchParams.has(name)) {
      throw new Error(
        `${variable} must not set ${name} as a parameter in production`,
      )
    }
  }
  if (["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) return
  const modes = url.searchParams.getAll("sslmode")
  if (modes.length !== 1 || modes[0] !== "verify-full") {
    throw new Error(
      `${variable} needs sslmode=verify-full for a remote production database`,
    )
  }
}

// Loopback and the reserved names that can never resolve on the internet.
function isLocalHost(hostname: string): boolean {
  return (
    ["localhost", "127.0.0.1", "[::1]"].includes(hostname) ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".test")
  )
}

export function readRuntimeConfig(env: RuntimeEnvironment): RuntimeConfig {
  const nodeEnv = readNodeEnv(env.NODE_ENV)
  const production = nodeEnv === "production"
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
  if (production) {
    assertUnpredictable("CLINIC_AUTH_SECRET", authSecret)
    assertUnpredictable("CLINIC_BOOTSTRAP_TOKEN", bootstrapToken)
  }
  if (production && origin.protocol !== "https:") {
    throw new Error("Production requires an HTTPS CLINIC_ORIGIN")
  }
  const database = readDatabase(
    env.CLINIC_DB_MODE,
    env.CLINIC_DATABASE_URL,
    production,
    env.CLINIC_PGLITE_DIR,
  )
  const localHttpsTest = readBoolean(
    env.CLINIC_LOCAL_HTTPS_TEST,
    "CLINIC_LOCAL_HTTPS_TEST",
  )
  if (production && localHttpsTest) {
    throw new Error("Production refuses CLINIC_LOCAL_HTTPS_TEST")
  }
  if (
    origin.protocol === "https:" &&
    !production &&
    !(localHttpsTest && nodeEnv !== "unset" && isLocalHost(origin.hostname))
  ) {
    throw new Error("An HTTPS CLINIC_ORIGIN requires NODE_ENV=production")
  }
  const attachmentRoot = readAttachmentRoot(env.CLINIC_ATTACHMENT_ROOT)
  const booking = readBookingConfig(
    env,
    database,
    production,
    origin.protocol === "https:",
  )
  assertDistinctSecrets([
    ["CLINIC_AUTH_SECRET", authSecret],
    ["CLINIC_BOOTSTRAP_TOKEN", bootstrapToken],
    ["CLINIC_BOOKING_SECRET", booking?.secret],
    ["CLINIC_BOOKING_OTP_SECRET", booking?.otpSecret],
    ["CLINIC_CALLBACK_SECRET", booking?.callbackSecret],
  ])
  return {
    port,
    trustedOrigin: origin.origin,
    authSecret,
    nodeEnv,
    ...(bootstrapToken === undefined ? {} : { bootstrapToken }),
    ...(attachmentRoot === undefined ? {} : { attachmentRoot }),
    ...(booking === undefined ? {} : { booking }),
    database,
  }
}
