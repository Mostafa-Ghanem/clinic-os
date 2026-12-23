# Operations Security Notes

## Environment Mode (`NODE_ENV`)
- Always set `NODE_ENV=production` in live deployments.
- Production mode enforces PostgreSQL (`CLINIC_DB_MODE=postgres`), an `https:` `CLINIC_ORIGIN`, explicit `CLINIC_TRUSTED_RELAYS`, and refuses `CLINIC_SYNTHETIC_MODE=true`.
- Startup rejects unknown `NODE_ENV` values and rejects an `https:` `CLINIC_ORIGIN` when `NODE_ENV` is unset.

## Secrets & Database Role
- `CLINIC_AUTH_SECRET`, `CLINIC_BOOTSTRAP_TOKEN`, `CLINIC_BOOKING_SECRET`, `CLINIC_BOOKING_OTP_SECRET`, and `CLINIC_CALLBACK_SECRET` must each be at least 32 characters and **distinct** from one another.
- The PostgreSQL login role used by `CLINIC_DATABASE_URL` must **not** have `SUPERUSER` or `BYPASSRLS`; startup verifies `pg_roles` for `current_user` and refuses to boot otherwise.

## Bootstrap Token Removal (`CLINIC_BOOTSTRAP_TOKEN`)
- Leave `CLINIC_BOOTSTRAP_TOKEN` unset during normal operation (disables `/v1/auth/register-owner`).
- If used to provision the first owner account, **remove `CLINIC_BOOTSTRAP_TOKEN` from the deployment environment and restart the API immediately after initial setup**.

## Reverse Proxy & `X-Real-IP` Rules
- Set `CLINIC_TRUSTED_RELAYS` to the comma-separated allowlist of reverse-proxy IP addresses only (required in production).
- Configure the reverse proxy to **overwrite** `X-Real-IP` with the single connecting client IP address (do not append to a client-supplied `X-Real-IP` header).
- Repeated or malformed `X-Real-IP` headers are rejected with `403`. `X-Forwarded-For` is never trusted.
