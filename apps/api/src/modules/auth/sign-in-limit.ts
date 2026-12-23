import { createHmac } from "node:crypto"
import { isIP } from "node:net"
import type { Transaction } from "@clinic-os/db/db"
import { AppError } from "../../lib/http.ts"
import { consumeQuota, pruneExpiredQuotas } from "./sign-in-limit-repo.ts"

const MINUTE_MS = 60 * 1000
export const PAIR_LIMIT = 5
export const CLIENT_LIMIT = 30
export const QUOTA_WINDOW_MS = 10 * MINUTE_MS
export const UNKNOWN_CLIENT = "unknown"

// Canonical text for an IP address, or undefined when it is not an address.
// IPv4-mapped IPv6 collapses to its IPv4 form.
export function canonicalAddress(value: string): string | undefined {
  const text = value.trim()
  const version = isIP(text)
  if (version === 0) return undefined
  if (version === 4) return text
  const host = new URL(`http://[${text}]/`).hostname
  const mapped = /^\[::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})\]$/i.exec(host)
  if (mapped !== null) {
    const high = Number.parseInt(mapped[1] ?? "0", 16)
    const low = Number.parseInt(mapped[2] ?? "0", 16)
    return `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`
  }
  return host.slice(1, -1)
}

// Parses CLINIC_TRUSTED_RELAYS once at startup. Errors never echo the value.
export function readTrustedRelays(
  env: Readonly<Record<string, string | undefined>>,
): ReadonlySet<string> | undefined {
  const raw = env.CLINIC_TRUSTED_RELAYS
  if (raw === undefined) {
    if (env.NODE_ENV === "production") {
      throw new Error("CLINIC_TRUSTED_RELAYS is required in production")
    }
    return undefined
  }
  const relays = new Set<string>()
  for (const entry of raw.split(",")) {
    const canonical = canonicalAddress(entry)
    if (canonical === undefined) {
      throw new Error("CLINIC_TRUSTED_RELAYS must list IP addresses only")
    }
    relays.add(canonical)
  }
  return relays
}

// Only the transport peer is trusted unless relays are configured. Behind a
// configured relay, the peer must be listed and send exactly one valid
// X-Real-IP header; a repeated header is joined by Headers.get and fails.
export function resolveClientAddress(
  peer: string | undefined,
  headers: Headers,
  trustedRelays: ReadonlySet<string> | undefined,
): string {
  const peerAddress = peer === undefined ? undefined : canonicalAddress(peer)
  if (trustedRelays === undefined) {
    return peerAddress ?? UNKNOWN_CLIENT
  }
  if (peerAddress === undefined || !trustedRelays.has(peerAddress)) {
    throw new AppError("FORBIDDEN")
  }
  const forwarded = headers.get("x-real-ip")
  const client = forwarded === null ? undefined : canonicalAddress(forwarded)
  if (client === undefined) {
    throw new AppError("FORBIDDEN")
  }
  return client
}

// Domain-separated HMAC: the stored value is never the raw email or address.
export function quotaDigest(
  secret: string,
  scope: "client" | "pair",
  value: string,
): Buffer {
  const key = createHmac("sha256", secret)
    .update("clinic-os/sign-in-limit/v1")
    .digest()
  return createHmac("sha256", key).update(`${scope}\0${value}`, "utf8").digest()
}

// Counts one sign-in attempt against the pair and the client quota. Both
// counters are written in the caller's transaction before any password check.
export async function countSignInAttempt(
  tx: Transaction,
  input: {
    readonly secret: string
    readonly email: string
    readonly client: string
    readonly nowMs: number
  },
): Promise<boolean> {
  const nowIso = new Date(input.nowMs).toISOString()
  const expiresIso = new Date(input.nowMs + QUOTA_WINDOW_MS).toISOString()
  await pruneExpiredQuotas(tx, nowIso)
  const clientAllowed = await consumeQuota(
    tx,
    {
      scope: "client",
      digest: quotaDigest(input.secret, "client", input.client),
      limit: CLIENT_LIMIT,
      windowMs: QUOTA_WINDOW_MS,
    },
    nowIso,
    expiresIso,
  )
  if (!clientAllowed) return false
  const pairAllowed = await consumeQuota(
    tx,
    {
      scope: "pair",
      digest: quotaDigest(
        input.secret,
        "pair",
        `${input.email}\0${input.client}`,
      ),
      limit: PAIR_LIMIT,
      windowMs: QUOTA_WINDOW_MS,
    },
    nowIso,
    expiresIso,
  )
  return pairAllowed && clientAllowed
}
