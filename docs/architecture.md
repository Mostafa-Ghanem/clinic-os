# clinic-os architecture

The first release comprises M0 Foundation (14 task families), M1 Clinic Operations (31 tasks) and M2 Booking and Reminders (10 tasks). M0 packets subdivide the task families without changing that count. M3–M6 have no release deliverables. The implementation specs are [decisions](decisions/), [data model](data-model.md), [conventions](conventions.md) and [M0 packets](../tasks/M0/README.md).

## Components and imports

| Component | Responsibility | Allowed workspace dependencies |
| --- | --- | --- |
| `apps/web` | React 19, Vite, code-based TanStack Router and TanStack Query. Staff shells at `/app` and `/reception`, public booking at `/book/$clinicSlug` | shared, i18n, ui |
| `apps/api` | Hono on Node 24, same-origin JSON under `/v1`, `/health` for process liveness | shared, db |
| `packages/shared` | Zod contracts and deterministic helpers | none |
| `packages/db` | PostgreSQL schemas, migrations, transaction and role setup, test drivers | none |
| `packages/i18n` | Arabic and English dictionaries and typed lookup | none |
| `packages/ui` | React primitives in the shadcn style, logical Tailwind utilities and Radix overlays | i18n |

Use scope `@clinic-os/` for package names. API features use `routes.ts → service.ts → repo.ts` and one or more `*.test.ts`. Composition lives in `app.ts`. Vite proxies `/v1` and `/health` to the loopback API in development. The production contract is one origin for site and API, with browser sessions in cookies. Use pnpm workspaces, Turbo for build orchestration, one root strict TypeScript config, Biome, dependency-cruiser and Vitest. Create workspace manifests when their packages gain their first files.

## Database trust and transactions

Use a separate PostgreSQL 16 migration credential and a restricted application login. Database roles `clinic_app`, `clinic_auth` and `clinic_public` are NOLOGIN, NOINHERIT, NOSUPERUSER and NOBYPASSRLS. The last role has public clinic lookup rights from M2. The runtime login has `SET` membership in these roles with inheritance disabled. It owns no application object and has no direct table grants. CI logs in as a restricted runtime login. Local PGlite starts one embedded session and exercises the real table ACLs and RLS as these roles through `SET LOCAL ROLE`. Migrations run through an administrative connection.

Each staff request validates a Better Auth session under `clinic_auth`. A server transaction enters `clinic_app`, sets `app.clinic_id` with parameterized `set_config(..., true)`, and looks up a live, active membership for the validated user and requested clinic before calling a feature repository. Treat the route clinic ID as a candidate. Supply only scoped transactions to repos. With no scope the RLS predicate evaluates to null and denies reads and writes. Commit or roll back and release before returning a response. Jobs and SSE use short, separately scoped transactions. An identity's own membership discovery is available only without tenant scope and with a user ID set from a valid session. The DB role protects against missing predicates and tenant-unsafe references. Authorization to select a tenant and role depends on trusted server code.

Global credential tables are available exclusively to `clinic_auth`. The narrow exception is a column-level `REFERENCES` grant to the migration owner where needed. Application queries join by membership and never return identity internals. The auth boundary uses an explicit route allowlist, same-origin unsafe requests, and server-side Better Auth APIs. Owner onboarding is authorized with a configured bootstrap token and atomic with creation of the clinic, Default branch, owner membership and provider. An owner can create a one-use invitation for any non-owner role. Local delivery is manual. M2 patient phone OTP is separate from staff auth.

## Release path

- M0 ends with scoped services CRUD and its Arabic staff screen, two-clinic isolation evidence, strong review and owner signoff on the reference module. A green PostgreSQL 16 run in public GitHub Actions is required. Browser runs are deferred until disk space is available.
- M1 adds patient files, visits and prescriptions, scheduling and queue, cashbox and billing. Attachment storage uses a private object interface with a local fake for tests. External credentials require an owner decision. Cash mutations, appointment transitions and their records commit together.
- M2 adds public booking, patient phone verification, reminders and optional deposits. A lookup role retrieves only matching published clinic metadata, then server-owned handlers run scoped projections or mutations. Adapters use fakes locally. Queue payloads contain references and clinic IDs. Worker claims, retries, interprocess notifications, connection reuse and write races are verified using PostgreSQL 16 CI. No patient identifiers or contact details go to queue payloads.

Online-only first release. Browser caches hold current in-memory state and clear query state on sign-out and clinic switch. No worker or persistent store for clinical data. See [library pins and source links](decisions/ADR-004.md).
