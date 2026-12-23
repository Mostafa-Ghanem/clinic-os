import { createHmac } from "node:crypto"
import { isIP } from "node:net"
import type { Transaction } from "@clinic-os/db/db"
import { AppError } from "../../lib/http.ts"
import {
  clearQuota,
  consumeQuota,
  pruneExpiredQuotas,
} from "./sign-in-limit-repo.ts"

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

// The limit key for a canonical client address. One IPv6 subscriber controls a
// whole /64, so its addresses count as one client. IPv4 stays exact.
function clientNetwork(address: string): string {
  if (isIP(address) !== 6) return address
  const [head = "", tail] = address.split("::")
  const groups = head === "" ? [] : head.split(":")
  if (tail !== undefined) {
    const last = tail === "" ? [] : tail.split(":")
    while (groups.length + last.length < 8) groups.push("0")
    groups.push(...last)
  }
  return `${groups.slice(0, 4).join(":")}::/64`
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
// The result is a limit key, not an address to connect to or to trust.
export function resolveClientAddress(
  peer: string | undefined,
  headers: Headers,
  trustedRelays: ReadonlySet<string> | undefined,
): string {
  const peerAddress = peer === undefined ? undefined : canonicalAddress(peer)
  if (trustedRelays === undefined) {
    return peerAddress === undefined
      ? UNKNOWN_CLIENT
      : clientNetwork(peerAddress)
  }
  if (peerAddress === undefined || !trustedRelays.has(peerAddress)) {
    throw new AppError("FORBIDDEN")
  }
  const forwarded = headers.get("x-real-ip")
  const client = forwarded === null ? undefined : canonicalAddress(forwarded)
  if (client === undefined) {
    throw new AppError("FORBIDDEN")
  }
  return clientNetwork(client)
}

export const INVITE_LIMIT = 5
export const INVITE_WINDOW_MS = 15 * MINUTE_MS

// Domain-separated HMAC: the stored value is never the raw email or address.
// The domain label keeps invite keys apart from every sign-in key.
export function quotaDigest(
  secret: string,
  domain:
    | "client"
    | "pair"
    | "invite-accept"
    | "password-change"
    | "reset-address"
    | "bootstrap-token",
  value: string,
): Buffer {
  const key = createHmac("sha256", secret)
    .update("clinic-os/sign-in-limit/v1")
    .digest()
  return createHmac("sha256", key)
    .update(`${domain}\0${value}`, "utf8")
    .digest()
}

// Counts one invite-accept start per client address and clinic. The row uses
// the existing client scope under an invite-only digest domain, so the table
// needs no new scope value and no migration.
export async function countInviteStart(
  tx: Transaction,
  input: {
    readonly secret: string
    readonly clinicId: string
    readonly client: string
    readonly nowMs: number
  },
): Promise<boolean> {
  const nowIso = new Date(input.nowMs).toISOString()
  const expiresIso = new Date(input.nowMs + INVITE_WINDOW_MS).toISOString()
  await pruneExpiredQuotas(tx, nowIso)
  return consumeQuota(
    tx,
    {
      scope: "client",
      digest: quotaDigest(
        input.secret,
        "invite-accept",
        `${input.clinicId}\0${input.client}`,
      ),
      limit: INVITE_LIMIT,
      windowMs: INVITE_WINDOW_MS,
    },
    nowIso,
    expiresIso,
  )
}

const BOOTSTRAP_CLAIM_MS = 100 * 365 * 24 * 60 * MINUTE_MS

// Spends the bootstrap token for good: one attempt in a window that outlives
// the deployment, stored as a digest. It runs in the registration transaction,
// so a failed registration leaves the token usable and two concurrent ones
// cannot both win. Rotating the auth secret forgets spent tokens.
export async function claimBootstrapToken(
  tx: Transaction,
  input: {
    readonly secret: string
    readonly token: string
    readonly nowMs: number
  },
): Promise<boolean> {
  return consumeQuota(
    tx,
    {
      scope: "client",
      digest: quotaDigest(input.secret, "bootstrap-token", input.token),
      limit: 1,
      windowMs: BOOTSTRAP_CLAIM_MS,
    },
    new Date(input.nowMs).toISOString(),
    new Date(input.nowMs + BOOTSTRAP_CLAIM_MS).toISOString(),
  )
}

export const CREDENTIAL_WINDOW_MS = 15 * MINUTE_MS
export const CREDENTIAL_WINDOW_SECONDS = 15 * 60
export const PASSWORD_CHANGE_LIMIT = 5
export const RESET_ADDRESS_LIMIT = 20

// Counts one credential attempt in a fixed window, in its own committed
// transaction, before any password check. A refused attempt writes nothing.
// The row uses the client scope under a credential-only domain label, so the
// table needs no new scope value and no migration.
export async function countCredentialAttempt(
  tx: Transaction,
  input: {
    readonly secret: string
    readonly domain: "password-change" | "reset-address"
    readonly subject: string
    readonly limit: number
    readonly nowMs: number
  },
): Promise<boolean> {
  const nowIso = new Date(input.nowMs).toISOString()
  const expiresIso = new Date(input.nowMs + CREDENTIAL_WINDOW_MS).toISOString()
  await pruneExpiredQuotas(tx, nowIso)
  return consumeQuota(
    tx,
    {
      scope: "client",
      digest: quotaDigest(input.secret, input.domain, input.subject),
      limit: input.limit,
      windowMs: CREDENTIAL_WINDOW_MS,
    },
    nowIso,
    expiresIso,
  )
}

// A successful password change clears the account's counter.
export async function clearPasswordChangeCount(
  tx: Transaction,
  input: { readonly secret: string; readonly subject: string },
): Promise<void> {
  await clearQuota(tx, {
    scope: "client",
    digest: quotaDigest(input.secret, "password-change", input.subject),
  })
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
