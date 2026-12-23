# Operations Security Notes

## Environment Mode (`NODE_ENV`)
- Always set `NODE_ENV=production` in live deployments.
- Production mode enforces PostgreSQL (`CLINIC_DB_MODE=postgres`), an `https:` `CLINIC_ORIGIN`, explicit `CLINIC_TRUSTED_RELAYS`, and refuses `CLINIC_SYNTHETIC_MODE=true`.
- Startup rejects unknown `NODE_ENV` values and rejects an `https:` `CLINIC_ORIGIN` unless `NODE_ENV=production`.
- The only exception is `CLINIC_LOCAL_HTTPS_TEST=true` with `NODE_ENV=development` or `test`, for loopback, `.localhost` and `.test` hosts. Production refuses the variable.

## Secrets & Database Role
- `CLINIC_AUTH_SECRET`, `CLINIC_BOOTSTRAP_TOKEN`, `CLINIC_BOOKING_SECRET`, `CLINIC_BOOKING_OTP_SECRET`, and `CLINIC_CALLBACK_SECRET` must each be at least 32 characters and **distinct** from one another.
- Production refuses an auth secret or bootstrap token with fewer than 8 different characters or made of a repeated part. Generate them, for example with `openssl rand -base64 32`.
- In production, a `CLINIC_DATABASE_URL` that is not loopback needs `sslmode=verify-full`, plus `sslrootcert` when the server uses a private certificate authority. Host and TLS overrides in other URL parameters are refused. The same rules apply to `CLINIC_QUEUE_DATABASE_URL`, even while booking is off.
- The PostgreSQL login role used by `CLINIC_DATABASE_URL` must be a plain login that is a member of `clinic_app`, `clinic_auth` and `clinic_public` only. Startup refuses to boot when the login has or can reach `SUPERUSER`, `BYPASSRLS`, `CREATEROLE` or `REPLICATION`, belongs to any other role (including built-in ones such as `pg_read_all_data`), or owns a table. Run migrations with a separate owner login.

## Bootstrap Token Removal (`CLINIC_BOOTSTRAP_TOKEN`)
- Leave `CLINIC_BOOTSTRAP_TOKEN` unset during normal operation (disables `/v1/auth/register-owner`).
- If used to provision the first owner account, **remove `CLINIC_BOOTSTRAP_TOKEN` from the deployment environment and restart the API immediately after initial setup**.

- The token registers one owner and then stops working, also after a restart. A registration that fails does not spend it. Use a new token for another clinic. Changing `CLINIC_AUTH_SECRET`, or restoring a backup from before the registration, makes a spent token usable again, so removing it still matters.

## Backup and Restore (`scripts/clinic-backup.ts`)
- Every command needs `CLINIC_BACKUP_KEY`: 32 random bytes in base64 (for example from `openssl rand -base64 32`). Pass it through the environment of the operator's shell only.
- Archives use AES-256-GCM. The dump, the attachments and the manifest are encrypted and authenticated, and no plaintext dump is written to disk. File names, file sizes and attachment IDs stay visible.
- **Never store the key beside the archives.** Losing it makes every archive made with it unreadable. Who holds the key, where, and how it is rotated is still an owner decision (`docs/open-questions.md`).
- `verify --from <archive>` authenticates an archive and prints its source database and date without touching a database. Check the date: an older valid archive also passes.
- Real records restore only with `--confirm-real-restore <source database>`, into an empty database and a new directory. Archives in the earlier unencrypted format are refused.
- A restore ends all sessions and closes open invitations, password reset links, booking manage links, pre-visit links, waiting-list offers and booking codes. Patients need a new manage link from reception.
- A restore also brings back passwords, memberships and pending messages as they were. Before reopening, deactivate staff who left after the backup, reset passwords changed since, and review pending reminders.
- Rehearse a restore on PostgreSQL 16 before the first real record and after every change to this procedure.

## Reverse Proxy & `X-Real-IP` Rules
- Set `CLINIC_TRUSTED_RELAYS` to the comma-separated allowlist of reverse-proxy IP addresses only (required in production).
- Configure the reverse proxy to **overwrite** `X-Real-IP` with the single connecting client IP address (do not append to a client-supplied `X-Real-IP` header).
- Repeated or malformed `X-Real-IP` headers are rejected with `403`. `X-Forwarded-For` is never trusted.

## Browser Security Headers
- The API sends `nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, a deny-all `Content-Security-Policy` and `Cross-Origin-Resource-Policy` on every response, and `Strict-Transport-Security` (one year) when `CLINIC_ORIGIN` is `https:`. The proxy must pass them through.
- The built web page carries its own `Content-Security-Policy` in a meta tag. A meta tag cannot forbid framing, so whatever serves the web files must add these headers to them:
  - `Content-Security-Policy: frame-ancestors 'none'`
  - `X-Frame-Options: DENY`
  - `X-Content-Type-Options: nosniff`
  - `Referrer-Policy: same-origin`
  - `Strict-Transport-Security: max-age=31536000`
- Add `includeSubDomains` or `preload` only after checking that every subdomain works over HTTPS; both are hard to undo.
- Redirect plain HTTP to HTTPS at the proxy.
- When a bot-check provider is chosen, add its script and frame origins to `apps/web/csp.ts`.

## Provider Callback History
- `callback_events` grows by one row per provider event and the application cannot delete from it. The migration owner may delete rows older than 30 days: `DELETE FROM public.callback_events WHERE created_at < now() - interval '30 days'`. A replayed STOP from before then cannot undo a newer opt-in.
