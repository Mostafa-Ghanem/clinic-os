# M1 clinic operations execution plan

The five lanes cover T1-01 through T1-31 plus administration families T1-A1 through T1-A8. There are 67 packets: 28 for patients, scheduling and shared setup, 26 for T1-15 through T1-31, and 13 for the eight administration families. Seven service/HTTP or backup splits were consolidated. The plan exceeds 60 because separate API and UI ownership, complete RLS suites, hosted restore evidence, and custody/reversal reviews remain necessary. Each packet keeps the five-file limit and roughly 300 authored lines. Merge narrower changes within the packet and escalate if that budget is not feasible.

## Dispatch and owner gate

An M1 packet may start once its **technical dependencies are merged and Hermes has reviewed the specific code it imitates**. The owner reviews the services module during implementation. Its approval and the final M0 PostgreSQL 16 evidence are required before M1 completion. Keep the reviewed owner signoff, Actions URL and tested SHA. No packet depends on T0-14f for approval. Workers commit locally on their assigned worktree branch, and the YAML branch field is a label. Publication is coordinator-owned.

Use the [M0 dispatch and review procedure](../M0/README.md) with these packet keys and exact allowlists. Reviewers use a fresh read-only session and a model from a different company. Luna is always `gpt-6-luna` max. Haiku implements pure contracts/functions. Reserve Hydrogen for T1-01a, T1-08, T1-15, T1-25 and T1-25a, with no quota-dependent fallback. Hermes reviews money, identity, authorization, isolation and concurrency in addition to cross-company review. Use the frozen approved lockfile and no new M1 dependencies. The baseline includes the Biome 2.6.11 correction once merged. Any later dependency revision needs an exact pin published at least three days before installation. Check at least 2 GB free before heavy execution. Use one Vitest worker. No local Docker, browser downloads, real records, provider calls, paid services or deployments.

| Lane | Contract and parallel start | Integration |
| --- | --- | --- |
| Patients | T1-02 after T0-05. T1-04/T1-04a/T1-05 use mocks while T1-03 implements real patient CRUD; T1-06a and T1-07b mock packet contracts. | T1-07c mounts patient API, dynamic patient layouts and private attachment storage. |
| Scheduling and queue | T1-09/T1-10 after T0-05. T1-12/T1-13/T1-14a/T1-29 use fake calendar/options/SSE while T1-11 and T1-14 build the API. | T1-14b requires working-hours API T1-A2 and verifies actual configured slots, booking and queue. |
| Visits and prescriptions | T1-18/T1-22 after T0-05 and T0-11 review. T1-19 and T1-24/T1-24a use typed mocks while imports and clinical APIs proceed. | T1-24b mounts clinical reads, writes, print and audit with real visits/Rx. |
| Billing and cashbox | T1-25b after T0-05 and T0-11 review. T1-27 and T1-28b build with typed fakes while ledger, corrections and cashbox proceed. | T1-28c uses real ledger/cashbox with refund, void and receipt. |
| Clinic administration | T1-A1 contract first, T1-A3a/T1-A6a use typed fakes. Hours, clinic settings, staff and identity build in separate modules. | T1-A8a registers admin. T1-A7a owns hosted restore evidence. T1-31 exercises owner configuration, staff and all clinical/billing lanes via real PGlite. |

Before services signoff, T1-02, T1-09 and T1-10 can start from the merged base contracts after Hermes review. T1-04c can start from T0-12. T1-18, T1-22 and T1-25b add T0-11, and T1-A1 adds T0-11/T0-12b. T1-01 starts immediately after the T0-10a/T0-14 migration chain and actual schema review. T1-01b needs reviewed app composition/runtime T0-14d/T0-10f. T1-04b needs the reviewed shell/gallery and T0-14e service slot. Other packets become eligible on the same dependency-and-review rule, including UI built against mocks. A dependency on a packet does not grant permission to change its files.

## Reference and exact M0 proposals

Before each relevant dispatch, reconcile the real implementation against the planned paths and checks below. At the latest reported merge checkpoint, T0-01, T0-01a, T0-05, T0-12, T0-12a and T0-14a were merged. In the services schemas `providerIds` retain input order. Repository output sorts them.

| Source | Verify against merged code |
| --- | --- |
| T0-03/03a/04 | `scripts/check-scope.ts`, `scripts/check-deps.ts` and `scripts/verify.ts` use the recorded base, actual forwarding of Vitest paths, one worker, shared coverage and PostgreSQL-mode runs in `.github/workflows/ci.yml`. |
| T0-05/11/14a | `packages/shared/src/base.ts` exact UUID/date/instant/mobile/money/pagination/error contracts, wildcard subpaths, deny-by-default role matrix and services strict DTO/list/null handling. |
| T0-06/06a/07b/14 | `packages/db/src/db.ts`, `migrate.ts`, test harness and schema modules expose restricted transaction, separate admin fixture path, date mapping and SQLSTATE causes. Check btree_gist, journal tail 0006, UTC formatting, service provider link and disposable RLS negative control. |
| T0-08/09/10b/10c/10f/11 | `apps/api/src/lib/tenancy.ts`, `http.ts`, `guard.ts`, `modules/auth/instance.ts`, `app.ts`, `index.ts` and `runtime-config.ts` provide transactional session/role checks, Origin, safe errors, no-store and request-ID. Verify app can commit/return before SSE and storage I/O, and role switches for auth reset do not widen repo capability. |
| T0-14b/14c/14d | Services `repo.ts`, `service.ts`, `routes.ts` and their tests use explicit scope/deletion predicates, lock ordering, one-snapshot pages, audit rollback and injectable app.request cookies/Origin/clock. |
| T0-12/12b/12c/13/13a/14e/14f | `apps/web/src/clinic-session.tsx`, `router.tsx`, `shell.tsx`, services API/form/page and tests, i18n index/dictionaries and UI controls/data/overlays supply relative typed fetch, same-origin cookies, cache clearing, guarded shell links, typed translations, RTL and SSR. |

M0 packet changes proposed for Hermes before dispatch:

- **T0-10a** Expand the role CHECK and Drizzle union in existing owned SQL/schema to doctor, secretary, nurse, accountant and branch_manager, required body role later, with no owner. Replace the invalid doctor case with invalid owner and add one accepted doctor fixture. Leave managed binding and `managed` column to T1-A4.
- **T0-10d** Rename issue/accept helpers to `issueStaffInvite` and `acceptStaffInvite`. Issue takes strict `{email,role}`, preserves exact stored role and 24-hour use-once contract, and creates or reactivates the tenant provider when a genuinely new doctor is enrolled. Never change an existing membership's role on acceptance. Accepting same active role is an idempotent membership no-op, conflicts with different/inactive role do not consume the invite. Audit issue and accepted membership without email, token or digest. Test all five roles, owner rejection, do not change other-clinic membership on ordinary invite, and preserve the PG race test. T1-A6b later adds managed custody to these paths.
- **T0-10e** Use the new helper names/schema, preserve relative paths and gates; add 400 owner role and successful doctor enrollment HTTP cases. Replace the single clinic-wide accept quota with trusted client/clinic-pair quota so an unrelated client cannot deny all clinic invite acceptance. Until trusted proxy handling exists use the immediate server transport peer only. Add distinct-client isolation; fail safely when a runtime peer is missing. T1-A5a handles durable sign-in quotas separately.
- **T0-11** Extend the exact permission schema with `settings:write`, `schedule:write` and `staff:manage` for owner only. Keep every existing grant including owner-only staff:invite. Update the exhaustive matrix from 72 to 90 assertions and retain scoped guard rollback cases. ADR-005's secretary example becomes one of the allowed non-owner invite roles.
- **T0-09a/T0-12/T0-12b** Keep merged behavior. T1-01b adds synchronous named API registrar injection without editing M0 auth services. T1-04c adds typed paired-catalog lookup without extending root dictionaries. T1-04b consumes the existing code-based root route and exports a typed root/route tuple composition. No edits to these three M0 packets are needed if the agreed exports exist.
- **T0-14e/T0-14f** Add `apps/web/src/lanes/reference-services.tsx` to T0-14e as an empty typed services route/link slot. T1-04b references it with the five M1 slots. For T0-14f, substitute that services slot for `apps/web/src/router.tsx` in the write list and register the existing page/link via the slot. Update the one shell smoke test to cover the composed root, after T1-04b is merged. If the actual root already has equivalent registration, use its exact path and repin both packets at G0. This prevents a root router conflict while services signoff proceeds.

## Waves and exact shared ownership

Waves count only M1 edges; check M0 dependencies independently. A later packet may start early when its own dependencies and reviewed reference are ready and all paths are available. Earlier baseline at `fb47470` had a 25-packet full chain (11 M1 packets). The original work now reaches at most 7 M1 packets by its original packet IDs, or 8 through the new patient and scheduling registration packets. The expanded full plan is 24 packets including M0 and 14 within M1. Its M1 chain runs T1-01 → T1-01a → T1-08 → T1-08a → T1-A4 → T1-15 → T1-15a → T1-20 → T1-25 → T1-25a → T1-26 → T1-26a → T1-28c → T1-31.

| Wave | Parallel packets with disjoint write paths |
| --- | --- |
| 1 | T1-01, T1-02, T1-04c, T1-09, T1-10, T1-18, T1-22, T1-25b, T1-A1 |
| 2 | T1-01a, T1-01b, T1-04, T1-04b, T1-12, T1-19, T1-24, T1-27, T1-28b, T1-A3a, T1-A6a |
| 3 | T1-03, T1-04a, T1-08, T1-13, T1-14a, T1-16, T1-24a, T1-29, T1-A3, T1-A8 |
| 4 | T1-05, T1-06, T1-07, T1-08a, T1-A2 |
| 5 | T1-06a, T1-07a, T1-07b, T1-11, T1-14, T1-A4 |
| 6 | T1-11a, T1-15, T1-A5, T1-A5a, T1-A6, T1-A6b |
| 7 | T1-11b, T1-15a, T1-A7, T1-A8a |
| 8 | T1-07c, T1-14b, T1-17, T1-20, T1-A7a |
| 9 | T1-21, T1-23, T1-25 |
| 10 | T1-25a, T1-30 |
| 11 | T1-24b, T1-26, T1-28 |
| 12 | T1-26a |
| 13 | T1-28c |
| 14 | T1-31 |

| Shared path or registration slot | Sole writer or ordered writers |
| --- | --- |
| DB migration journal | T1-01 → T1-01a → T1-08 → T1-08a → T1-A4 → T1-15 → T1-15a → T1-20 → T1-25 → T1-25a. Indices 7–16, `when = 1767225600000 + idx * 1000`. Never edit merged SQL. Group tables by dependency and viable isolation coverage. |
| Root API app, web router, i18n index | Single M1 writers T1-01b, T1-04b and T1-04c respectively. Other M1 packets own lane registrars, complete feature modules and feature-local ar/en pairs. Shared root dictionaries have zero M1 writers. |
| API and web registration slots | Patient T1-07c, scheduling T1-14b, medical T1-24b, billing T1-28c after their respective scaffolds; administration stubs T1-A1 then T1-A8a. |
| API runtime entry | T1-A5a → T1-A7. T1-A5a updates M0 auth routes after T0-10e. |
| Patient records schema | T1-01a → T1-15 adds deferred attachment visit FK and supporting index. |
| M0 invite/schema/CI paths | T1-A4 follows M0 identity/invitation schema; T1-A6b follows M0 invite implementation; T1-A7a extends the T0-04 hosted workflow. |

Each tenant migration includes authoritative SQL, a Drizzle mirror and the non-owner isolation suite. Seed distinct synthetic A/B UUIDv7s with separate privileged setup or authorized transactions. For each new table verify current_user=clinic_app, non-owner with no bypass and RLS active. Unfiltered scope A returns exactly A's fixture IDs, unscoped is empty, foreign insert or key change 42501, foreign update zero where permitted or 42501 for append-only. DELETE denied and every cross-tenant FK rejects with 23503. Each packet's disposable control disables RLS through admin and observes both tenants. Start independent test transactions after expected SQL failures. Use PostgreSQL 16 for separate physical connections, real restricted login, races and hosted restore. Keep one PGlite connection locally.

## Adversarial review and production decisions

| Severity | Perspective and gap | Disposition |
| --- | --- | --- |
| Blocking | Owner cannot populate working hours or location data. A doctor with no eligible provider cannot be booked. | Fixed by T1-A2/A3/A3a and role-linked provider setup. Scheduling integration requires the working-hours API. |
| Blocking | Owner or receptionist could record an incorrect amount with no auditable correction, double refund, or move cash through a closed drawer. | Fixed by append-only corrections, ordered locks, scoped replay, Cairo period reporting, exact formulas and separate PG races. Cashier prepares own drawer before cash intake. Manual payment recording is the approved scope. |
| Blocking | An owner of one clinic can take over an identity shared with another, or disable the last owner. | Fixed by immutable custody for explicit managed invitations only, no owner mutation, per-request live membership, and operator-only owner recovery. Shared identities have self-service credential change. |
| Blocking | Someone in another clinic sees appointment/patient/receipt data, manipulates a foreign key or keeps a queue open after access is revoked. | Fixed by guarded transactions, precise foreign-key checks, restricted row tests, no-store, scoped SSE membership rechecks and application/browser cache separation. |
| Blocking | Sign-in or invite acceptance crowds out a known account or an entire clinic. | Fixed in persistent sign-in scope and proposed M0 invitation pair limiter. Owner must approve production relay addresses and header handling before enabling forwarded mode. |
| Blocking | Restart loses files or recovery produces metadata without bytes and incorrect grants. | Fixed by private disk adapter and quiesced hosted restore test. Owner must approve encrypted destination, retention, trusted operator and recovery drill before real records. |
| Blocking for real care | Doctor sees synthetic diagnoses, safety rules or legal consent as approved clinical material. | Synthetic labels and explicit draft-only development rules. Owner/counsel approve legal copy and storage, clinician approves real catalogs, interactions, vital presentation and use. |
| High | Doctor overwrites a newer visit, records print output as if it were delivered, or shares an unrestricted link. | Fixed with visit version conflict, staff-only print links and delivery-independent print intent. Patient-facing links or sending require owner/privacy approval and clinician review. |
| High | Clinical reads lack an accountable trail, or role projections leak notes. | Fixed by medical-file view and change audits, server-built nurse vitals-only visits, Rx restricted to owner/doctor. Owner sets retention and real-record access policy. |
| High | Secretary books on a repeated/nonexistent Cairo time, or a second session overbooks. | Fixed by explicit DST disambiguation, GiST exclusion and PG races. Schedule edits do not erase existing bookings; manual reschedule remains available. |
| Medium | Shared household phones prompt mistaken duplication; national ID, clinical payload or money notes leak into telemetry. | Fixed by advisory duplicate matches, explicit confirmation, safe envelope/log and minimized billing lookup; no logging of payloads or URLs. |
| Medium | An offline or interrupted browser appears to have saved, printed or paid. | Fixed by server-confirmed status, nonpersistent drafts, reconnect and stable retry keys; browser and print verification deferred. |
| Medium | Lab recording, live reminders, inbound/public booking, and live payment gateways unavailable. | Outside these packets. Tables and synthetic workflows support this release scope; M2 owns public automation. Owner decides whether to expand before production. |

Real consent wording, clinical data/rules, private hosting and retention, ingress trust, recovery operation and any external prescription sharing are the unresolved production decisions. Synthetic consent, private media limits, branch/day queue order and correction workflow are specified development defaults. Attachment PDF/PNG/JPEG signature checks are format checks, with scanning and policy still needed for real records.

## Recovery drill and deferred evidence

Operator recovery runs the local password command with scoped operator credential, a supplied owner UUID, and concealed stdin; it revokes current sessions. Do not expose this command through HTTP. Before backup stop writer API, jobs and SSE, verify the maintenance hold, export database plus referenced private blobs and manifest into the approved private destination. Restore only into an empty isolated target and new private directory, revalidate grants, scope, data/blob hashes and login. Resume service only after recovery is verified. Never publish backups or real fixture data with test artifacts.

T1-31 runs the entire clinic day through real API/PGlite now and checks translation completeness. Playwright stays deferred, including keyboard/focus, print, clipboard, file picker/download and the browser clinic day. The coordinator records PG16 concurrency and restore evidence on the reviewed revision before closing M1. Every worker reports INSPECTED, CHANGED, VERIFIED with command exit codes and last ten lines, and UNSURE with deferred checks.
