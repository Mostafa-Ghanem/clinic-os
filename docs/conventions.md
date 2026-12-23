# clinic-os conventions

## Code and HTTP

- Use ESM, explicit file extensions for local TypeScript imports, camelCase in TypeScript/JSON, snake_case in SQL and kebab-case for filenames, paths and task flags. Use Zod strict input objects, `z.infer` and exact exported module subpaths. Internal IDs use UUIDv7, with IDs generated at the server boundary. Convert snake_case in the repo.
- Scope staff resources under `/v1/clinics/:clinicId`. Success is `{ "data": ... }`, lists carry `{ "data": [...], "page": 1, "pageSize": 20, "total": 0 }`, and successful deletion has status 204 with an empty body. The error shape is `{ "error": { "code": "VALIDATION_ERROR", "messageKey": "errors.validation", "requestId": "<uuid>", "details": [{ "path": "body.name", "code": "invalid_type" }] } }`. Omit details when there are none. Never send DB or stack errors.
- Status mapping is 400 `VALIDATION_ERROR` / `errors.validation`, 401 `UNAUTHENTICATED` / `errors.unauthenticated`, 403 `FORBIDDEN` / `errors.forbidden`, 404 `NOT_FOUND` / `errors.notFound`, 409 `CONFLICT` / `errors.conflict`, 410 `INVITE_UNAVAILABLE` / `errors.inviteUnavailable`, 429 `RATE_LIMITED` / `errors.rateLimited` and 500 `INTERNAL_ERROR` / `errors.internal`. 403 identifies membership or permission failures. A missing or out-of-scope entity inside an authorized tenant yields 404.
- Generate a fresh request UUIDv4 on every HTTP request and return it in `X-Request-Id`. Ignore incoming IDs. Log only a structured object with `requestId`, method, status and elapsed milliseconds. No URL, query string, bodies, cookie or authorization headers, clinical contents or tokens. Return `Cache-Control: no-store` on API results. Compare browser mutation `Origin` against the configured origin, including auth flows.
- Staff routes validate session, clinic membership and permission before invoking services. Repos receive the active transaction and explicit clinic key. Include clinic predicates in repos for clarity alongside DB isolation. Apply `deleted_at IS NULL` in active business queries. Store core writes and audit events in the transaction.

## Values and display

- EGP only. `price_piastres: 125050` represents EGP 1,250.50. Persist integer nonnegative piastres and sum aggregate values with sufficient width. Place decimal conversion at input/display boundaries. Return money as integer piastres. Persist events as `timestamptz` and serialize UTC RFC 3339 with milliseconds. Calendar dates are Gregorian `YYYY-MM-DD`. Store weekly service hours as local `time` values. Use explicit `Africa/Cairo` for schedule conversion and display. Pass a clock to business logic. On ambiguous local wall times M1 chooses the earlier occurrence. Reject nonexistent times.
- Persist Egyptian mobiles as `+20` plus a ten-digit mobile beginning with `10`, `11`, `12` or `15`. M0 schemas accept canonical input only. Use synthetic names such as «مريض تجريبي أ» and fixtures such as `+201000000000`. Do not contact fixture numbers.
- Default document `lang="ar" dir="rtl"` and use `en` with LTR for English. Use logical layout utilities (`ps`, `pe`, `start`, `end`, `text-start`) and explicit LTR for phone, times, codes and structured IDs. Components receive labels from i18n. Prefer semantic controls, focus visibility, accessible names and keyboard handling. Use native forms and CSS where possible.

## Evidence

Vitest runs Node tests with a single worker. DB tests run the same migrations and checks with PGlite locally and PostgreSQL 16 in CI. Prefer `app.request()`, typed server mocks and SSR rendering for local HTTP/UI checks. No browser install in M0. The named Playwright runs and two-session CI scenarios are listed in [the M0 runbook](../tasks/M0/README.md).
