# M1 patients and scheduling execution plan

These 25 packets cover T1-01 through T1-14. Lettered packets divide implementation ownership within a task family. The plan has no new dependencies. Use the M0 frozen lockfile, including the owner-approved Biome 2.6.11 correction when it lands. For any future dependency change, the owner must approve a revised packet and a pin published at least three days before installation. Keep the release-age check enabled.

## Owner gate and reference checks

Dispatch **zero M1 packets** until the owner signs off on the services module on the reviewed M0 revision, including its disposable isolation negative control. Record the approval and the successful PostgreSQL 16 Actions URL and SHA from the M0 gate. The planned paths below come from M0 packets. Before dispatch, compare them against the actual merged code and update this plan if a path, signature, check or layer differs.

| M0 packet | Planned paths and exact pre-dispatch checks |
| --- | --- |
| T0-03, T0-03a, T0-04 | Confirm `scripts/check-scope.ts` and `scripts/check-deps.ts` accept the M1 YAML shape and compare from the dispatch base. Verify `pnpm test` forwards file selectors, uses one worker, coverage flags work for shared modules, and `pnpm verify --all` actually runs the PostgreSQL-mode suites under `.github/workflows/ci.yml`. Check the corrected lockfile and frozen install. |
| T0-05, T0-11, T0-14a | Confirm `packages/shared/src/base.ts` exports id/date/instant/mobile/page/error schemas with the wire formats these packets assume, `packages/shared/package.json` provides the wildcard subpaths, `packages/shared/src/permissions.ts` matches T0-11, and `packages/shared/src/services.ts` uses the same strict object, envelope and omission conventions. |
| T0-06, T0-06a, T0-14 | Confirm `packages/db/src/db.ts`, `packages/db/src/migrate.ts` and `packages/db/test/database.ts` expose the planned transactions, separate admin and restricted test role, PostgreSQL mode, SQLSTATE shape, and PGlite btree_gist support. Verify the Drizzle journal tail in `packages/db/drizzle/meta/_journal.json` is 0006, SQL breakpoints and timestamp sequence match, and schema subpaths resolve. Compare `packages/db/src/schema/services.ts` and `packages/db/test/services.test.ts` for index/FK naming, isolation, role flags and disposable negative control. |
| T0-08, T0-09, T0-10c, T0-10f, T0-11 | Confirm `apps/api/src/lib/tenancy.ts`, `apps/api/src/lib/http.ts`, `apps/api/src/lib/guard.ts`, `apps/api/src/modules/auth/instance.ts`, `apps/api/src/app.ts`, `apps/api/src/index.ts` and `apps/api/src/runtime-config.ts` expose the trusted session, active membership and role scope, safe errors, Origin check, request ID/no-store and runtime dependency wiring. Verify the guard commits before a response returns and determine how attachments and SSE reuse a short scope without retaining it through I/O. Check runtime local/production distinction for the fake. |
| T0-14b, T0-14c, T0-14d | Compare `apps/api/src/modules/services/repo.ts`, `service.ts`, `routes.ts` and their tests within that directory. Recheck explicit tenant/active predicates with an already scoped transaction, locks, one-snapshot pagination, UTC date mapping, error cause/constraint mapping, injected clock/IDs, audit rollback, app.request cookie/Origin fixtures and composition in `app.ts`. |
| T0-12, T0-12b, T0-12c, T0-13, T0-13a, T0-14e, T0-14f | Check `apps/web/src/features/services/api.ts`, `form.tsx`, `page.tsx` and their tests within that directory for relative typed fetch, safe message keys, cache partitioning, mutation invalidation and SSR. Confirm `apps/web/src/clinic-session.tsx`, `apps/web/src/router.tsx`, `apps/web/src/shell.tsx`, `packages/i18n/src/ar.json`, `en.json` and `index.ts` within the i18n source, and the UI exports in `packages/ui/src/controls.tsx`, `data.tsx` and `overlays.tsx` can support a guarded reception flow, localized controls, RTL and sign-out/clinic-switch clearing. Verify the planned /reception shell offers an appropriate place for session and clinic selection. |

## Dispatch and verification

Use the [M0 dispatch and review procedure](../M0/README.md) and the exact packet keys, write lists and task branches here. Workers work locally and never publish. Each packet names one author model and an independent reviewer slot. Luna means `gpt-6-luna` at max. Use Haiku for pure functions and Hydrogen for the tenant migrations or the SSE authorization and connection lifecycle. A reviewer uses a fresh read-only session with a model from a different company. Hermes also arranges strong review of migrations, authorization, consent, attachments, scheduling races and SSE. Reject an unlisted edit or a packet that exceeds five written files or about 300 authored lines. Scope and dependency checks run against each packet and dispatch base. Run listed acceptance commands from the root with one test worker, after confirming at least 2 GB free. For PostgreSQL-specific cases use the existing hosted harness. No local Docker, browser downloads, real records, external providers or deployments.

Packets in a row can run in parallel within the worker-slot limit. Hermes can advance a later ready packet early if dependencies are merged and all its paths are available. Keep prior SQL immutable. The migration journal appends indices 7–10, with `when = 1767225600000 + idx * 1000` and standard statement breakpoints.

| Wave | Parallel packets with disjoint write paths |
| --- | --- |
| 1 | T1-01, T1-02, T1-09, T1-10 |
| 2 | T1-01a, T1-03 |
| 3 | T1-03a, T1-08 |
| 4 | T1-04, T1-06, T1-07, T1-08a |
| 5 | T1-04a, T1-07a, T1-11 |
| 6 | T1-05, T1-11a |
| 7 | T1-06a, T1-11b |
| 8 | T1-07b, T1-11c |
| 9 | T1-12, T1-14 |
| 10 | T1-13 |
| 11 | T1-14a |

| Shared path | Writers in merge order |
| --- | --- |
| DB migration journal | T1-01 → T1-01a → T1-08 → T1-08a |
| API app composition | T1-03a → T1-06 → T1-07a → T1-11c → T1-14 |
| Web router | T1-04a → T1-05 → T1-06a → T1-07b → T1-12 → T1-13 → T1-14a |
| Arabic and English dictionaries | T1-04 → T1-05 → T1-06a → T1-07b → T1-12 → T1-13 → T1-14a |

Every tenant migration includes its own SQL, Drizzle mirror and isolation suite. Seed valid fixtures for clinics A and B using distinct synthetic UUIDv7s and separate privileged setup or authorized transactions. Before executing the probes, assert current_user = clinic_app, distinct table owner, rolsuper=false, rolbypassrls=false and row_security_active=true. For **each** new tenant table, unfiltered SELECT in scope A returns exactly A's seeded IDs, empty/unset scope returns zero, B-key insert or A→B tenant reassignment yields SQLSTATE 42501, and foreign-row update affects zero where allowed. For append-only tables assert every attempted update returns 42501. Assert DELETE is denied on every table and cross-clinic composite references fail with 23503 for otherwise valid rows. Where a packet calls for the disposable negative control, disable RLS through admin only on the named table, prove that A sees both tenants' seeded IDs, and dispose of the database. Never run DDL under the tested runtime role. Tests use independent reset transactions after expected constraint errors.

Use the least-privilege T0-11 matrix. Secretary handles patient demographics and appointments, doctors handle clinical reads and writes plus appointment reads, and nurses can read clinical and appointment data. Appointment mutations stay with roles granted appointments:write, and clinical tabs stay behind medical permissions. Use synthetic names, identifiers and phone fixtures only. API logs carry request metadata defined in conventions. Patient demographics and booking notes are sensitive even on staff-only routes. Reuse the M0 audit table for factual change summaries; the later audit-extension packet remains pending.

Scheduling tests seed schedule and exception rows through the authorized fixture harness. This scope provides a read-only doctor calendar, phone booking, and waiting-room behavior. Editing clinic schedule setup, managing provider assignments beyond M0, and public booking are outside these packets. No provider, branch, date or appointment selector grants access by itself. A tenant membership is validated before each repository query. UI tests cover local Node SSR, mocked transport and type/build checks.

## Owner decisions and proposed data-model updates

| Decision | Proposed default for this plan |
| --- | --- |
| Approve the M0 reference and actual interfaces | Required before any M1 dispatch. Reconcile the checks above against merged code. |
| Approve development consent semantics and specimen text | Five versioned choices are care, records, contact, attachments and acknowledgment. Store choices even when declined. `signed_by` is the signer display name. Use Cairo birthday, Mar 1 for Feb 29 anniversaries in non-leap years and require a recorded birth date before recording synthetic consent. Real wording, signer assurance, legal review and handling real data need separate approval. |
| Approve storage policy | Private volatile fake for development, PDF/PNG/JPEG allowlist with signature sanity check, exact 20971520-byte bound. Reserve consent attachment kind for an approved content flow. The owner must approve hosting, retention, scanning and access policy before real documents or records are handled. |
| Approve scheduling workflow details | Branch/day queue numbers increase, off overrides extra windows, extras use five-minute grids, provider exclusions span branches and room exclusions are branch-safe. Only status changes enter `appointment_events`. All actual changes also get M0 audit summaries. Waiting room uses polling of committed DB state with two-second refresh and separate staff authorization per poll. Approve before dispatching packets that depend on these operational rules. |

Propose adding the consent version keys, signer meaning, unknown-DOB handling and leap-day rule to the consent notes in the data model after owner approval. Add supported attachment media, the local fake's volatile lifecycle, and the reserved consent kind to the service-level notes. Clarify that T1-01a creates the patient record extensions and leaves the visit FK until the visits migration. Document the queue's branch/day scope via its appointment join and branch-lock rule, and the distinction between lifecycle history and audit records for rescheduling and note changes. The existing tables can express these choices without adding columns. The remaining model and later task families are outside this plan.

## Deferred evidence

- Playwright remains deferred. Cases include patient search and duplicate confirmation, editing and tab navigation, guardian form and print preview, attachment limits and downloads, calendar changes, phone booking, and waiting-room reconnect and keyboard controls.
- The coordinator records PostgreSQL 16 hosted evidence for simultaneous exclusion, branch queue allocation and observation of committed queue state from separate sessions. State is polled for this staff SSE path, so its integration evidence is cross-connection snapshot visibility. Leave broader M0 runbook checks for interprocess notifications to features using them.
- Each worker reports INSPECTED, CHANGED, VERIFIED with exit codes and last ten lines, and UNSURE with unresolved evidence. The coordinator owns the final merged revision and publication.
