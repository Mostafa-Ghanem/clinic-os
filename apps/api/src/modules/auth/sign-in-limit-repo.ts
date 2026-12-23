import type { Transaction } from "@clinic-os/db/db"

export type QuotaScope = "client" | "pair"

export interface QuotaRule {
  readonly scope: QuotaScope
  readonly digest: Buffer
  readonly limit: number
  readonly windowMs: number
}

// Counts one attempt in a fixed window. The row is created or updated in one
// statement; the WHERE clause refuses the increment once the window is full,
// so a denied attempt writes nothing. Returns true when the attempt is allowed.
export async function consumeQuota(
  tx: Transaction,
  rule: QuotaRule,
  nowIso: string,
  expiresIso: string,
): Promise<boolean> {
  const result = await tx.query<{ attempts: number }>(
    `INSERT INTO sign_in_limits (scope, subject_digest, window_start, attempts, expires_at)
     VALUES ($1, $2, $3::timestamptz, 1, $4::timestamptz)
     ON CONFLICT (scope, subject_digest) DO UPDATE SET
       window_start = CASE WHEN sign_in_limits.expires_at <= $3::timestamptz
         THEN $3::timestamptz ELSE sign_in_limits.window_start END,
       attempts = CASE WHEN sign_in_limits.expires_at <= $3::timestamptz
         THEN 1 ELSE sign_in_limits.attempts + 1 END,
       expires_at = CASE WHEN sign_in_limits.expires_at <= $3::timestamptz
         THEN $4::timestamptz ELSE sign_in_limits.expires_at END
     WHERE sign_in_limits.expires_at <= $3::timestamptz
       OR sign_in_limits.attempts < $5
     RETURNING attempts`,
    [rule.scope, rule.digest, nowIso, expiresIso, rule.limit],
  )
  return result.rowCount === 1
}

// Removes at most 100 expired windows per pass. An unexpired window is never
// touched, so cleanup cannot reset a live quota.
export async function pruneExpiredQuotas(
  tx: Transaction,
  nowIso: string,
): Promise<void> {
  await tx.query(
    `DELETE FROM sign_in_limits
     WHERE (scope, subject_digest) IN (
       SELECT scope, subject_digest FROM sign_in_limits
       WHERE expires_at <= $1::timestamptz
       ORDER BY expires_at
       LIMIT 100
       FOR UPDATE SKIP LOCKED
     )`,
    [nowIso],
  )
}

// Deletes one counter row. Used only after a successful credential change.
export async function clearQuota(
  tx: Transaction,
  rule: { readonly scope: QuotaScope; readonly digest: Buffer },
): Promise<void> {
  await tx.query(
    "DELETE FROM sign_in_limits WHERE scope = $1 AND subject_digest = $2",
    [rule.scope, rule.digest],
  )
}
