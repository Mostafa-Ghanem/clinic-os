# M1 clinic operations execution plan

M1 has 74 packets in five lanes: patients, scheduling and queue, visits and prescriptions, billing and cashbox, and clinic administration. They cover T1-01 to T1-31 and T1-A1 to T1-A8. Each packet writes at most five files. A worker whose packet cannot fit roughly 300 authored lines without cutting a test reports that to Hermes and never drops the test.

## Dispatch and owner gate

A packet may start when its **technical dependencies are merged and Hermes has reviewed the specific code it imitates**. Owner approval of the services module and the final M0 PostgreSQL 16 evidence are needed to complete M1, not to start its packets. Keep the signoff, Actions URL and tested SHA. Workers commit locally on their assigned worktree branch, and the YAML branch field is a label. The coordinator publishes.

Use the [M0 dispatch and review procedure](../M0/README.md). Reviewers use a fresh read-only session and a model from a different company. Luna is always `gpt-6-luna` at max. Haiku writes the pure contracts and functions. No M1 packet is assigned to Hydrogen; it is only the fallback when a Luna attempt fails. Hermes adds a strong review for every migration and for money, identity, authorization, isolation and concurrency. Use the frozen lockfile and no new dependencies. Check for 2 GB of free disk before heavy runs and use one Vitest worker. No local Docker, browser downloads, real records, provider calls, paid services or deployments.

**Consecutive packets.** Give one worker a run of dependent packets when nobody else can use the time in between. It makes one commit per packet, each with its own acceptance output, and starts the next packet on top while a reviewer reads the previous commit. A requested change is fixed in a new commit before the run continues past the next packet. Merge in order. Good runs are the nine migrations, T1-26 with T1-26a, T1-11 or T1-11a with T1-11b, and T1-04 with T1-04a and T1-05.

| Lane | Can start against contracts and mocks | Integration |
| --- | --- | --- |
| Patients | T1-02 and T1-02a, then the screens T1-04, T1-04a, T1-05, T1-06a, T1-06c and T1-07b | T1-07c mounts patients, health facts, consents and attachments |
| Scheduling and queue | T1-09 and T1-10, then T1-12, T1-13, T1-13a, T1-14a and T1-29 | T1-14b runs booking and the queue on real working hours |
| Visits and prescriptions | T1-18 and T1-22, then T1-19, T1-24 and T1-24a | T1-24b mounts clinical pages with the allergy banner |
| Billing and cashbox | T1-25b, then T1-27, T1-27a and T1-28b | T1-28c runs the real ledger and drawer |
| Administration | T1-A1, then T1-A3a, T1-A3b, T1-A6a, T1-A6c and T1-30a | T1-A8a mounts settings, staff, invitations, audit and access history |

## Shared seams

- **API lanes.** T1-01b creates four no-op registrars next to the one from T1-A1. Only the integration packet of a lane fills its registrar. Feature packets export their own registrar and test it through the injection seam.
- **Web lanes.** Every slot file exports `buildXRoutes(root: AnyRoute): readonly AnyRoute[]` and `laneNav(locale, membership): readonly LaneLink[]` with `LaneLink = {shell: 'app' | 'reception', href: string, label: string}`. Router.tsx composes six slots once, in T1-04b. T0-14f fills the services slot after that.
- **Patient tabs.** `patientSections` and `PatientFileLayout` from T1-05 are the only source of patient tabs. T1-07c, T1-24b, T1-28c and T1-A8a wrap their pages in that layout.
- **Browser helpers.** T0-12d owns API calls, money parsing and display, and Cairo formatting for all screens.
- **Names and letterhead.** `GET /profile` (T1-A3) gives clinic, branches and doctors. `GET /staff-directory` (T1-A6) gives staff names. Both need only `clinic:read`.

## Order and exclusive paths

The longest chain is 22 packets including M0, down from 24, and 12 within M1, down from 14. The ten M0 packets of that chain and T1-A4 are already built, so 11 remain: T1-01 → T1-08 → T1-08a → T1-01a → T1-25 → T1-25a → T1-15 → T1-20 → T1-21 (or T1-23) → T1-24b → T1-31. Nine migrations that share one ordered journal set this length. Two migrations can never be written at the same time, because Drizzle skips a migration whose timestamp is older than the last one applied. The order puts the lanes with the longest remaining work first. As one consecutive run, the remaining eight migrations are one assignment, which leaves four assignments in a row. After that the limit is the number of workers, not dependencies.

Waves count only M1 edges. Check M0 dependencies separately. A packet may start as soon as its own dependencies are merged.

| Wave | Parallel packets with disjoint write paths |
| --- | --- |
| 1 | T1-02, T1-02a, T1-04c, T1-09, T1-10, T1-18, T1-22, T1-25b, T1-A1, T1-A4 |
| 2 | T1-01, T1-01b, T1-04, T1-04b, T1-12, T1-19, T1-24, T1-27, T1-28b, T1-30a, T1-A3a, T1-A3b, T1-A5a, T1-A6a, T1-A6c |
| 3 | T1-03, T1-04a, T1-08, T1-13, T1-14a, T1-24a, T1-27a, T1-29, T1-30, T1-A3, T1-A5, T1-A6, T1-A6b, T1-A8 |
| 4 | T1-05, T1-08a, T1-13a, T1-A2 |
| 5 | T1-01a, T1-06a, T1-06c, T1-07b, T1-11, T1-11a, T1-14, T1-A8a |
| 6 | T1-06, T1-06b, T1-07, T1-11b, T1-16, T1-25 |
| 7 | T1-07a, T1-14b, T1-25a, T1-A7 |
| 8 | T1-07c, T1-15, T1-26, T1-28, T1-A7a |
| 9 | T1-17, T1-20, T1-26a |
| 10 | T1-21, T1-23, T1-28c |
| 11 | T1-24b |
| 12 | T1-31 |

| Shared path | Sole writer or ordered writers |
| --- | --- |
| DB migration journal | T1-A4 → T1-01 → T1-08 → T1-08a → T1-01a → T1-25 → T1-25a → T1-15 → T1-20, indices 7–15, `when = 1767225600000 + idx * 1000`. Never edit merged SQL. |
| `apps/api/src/app.ts`, `apps/web/src/router.tsx`, `packages/i18n/src/index.ts` | T1-01b, T1-04b and T1-04c. Root dictionaries have no M1 writer. |
| Lane slots | T1-07c, T1-14b, T1-24b and T1-28c after their scaffolds; administration T1-A1 then T1-A8a; services T0-14e then T0-14f. |
| `apps/api/src/index.ts` | T0-10f → T1-A5a → T1-A7. T1-A5a also changes the auth routes after T0-10e. |
| `patient-records.ts` in the DB schema | T1-01a → T1-15 for the deferred attachment link |
| `reception.tsx` | T1-13 → T1-13a |
| M0 invitation code and CI workflow | T1-A6b after T0-10d; T1-A7a after T0-04 |

## Isolation matrix

Each tenant migration includes authoritative SQL, a Drizzle mirror and the isolation suite from `packages/db/test/isolation.ts` (T1-01). Seed distinct synthetic A and B rows with separate privileged setup or authorized transactions. For each new table verify `current_user = clinic_app`, not the owner, no superuser or bypass flag and active, forced RLS. An unfiltered read in scope A returns exactly the A fixture IDs, and a read without scope returns nothing. A foreign insert or key change -> 42501. A foreign update affects zero rows where UPDATE is granted, and -> 42501 on append-only tables. DELETE is denied and every cross-tenant foreign key -> 23503. The disposable control disables RLS through admin and sees both tenants. `verifyAllTenantTables` checks the whole catalog, so a table without isolation fails even when its author forgot the test. Start a new transaction after each expected SQL failure. Physical connections, the real restricted login, races and restore run on PostgreSQL 16 in Actions. PGlite keeps one connection.

## Decisions built into the plan

| Area | Behaviour |
| --- | --- |
| Allergies | An empty list is never shown as safe. The status is not asked, none known or recorded, prescriptions warn until it is known, and printing checks again. |
| Clinical edits | Version conflicts are shown, unsaved text stays on screen, and every replaced visit version is kept in `visit_revisions`. |
| Doctor's own queue | A doctor can bring in and finish patients of their own schedule only. All other appointment changes need the reception permission. |
| Walk-ins | A walk-in takes a free slot of the day like any booking. When the day is full, the owner adds extra hours. |
| Money | Ledger rows are never changed. Refunds use the original method, corrections need owner or accountant, and discounts by reception are allowed and visible in the audit history. |
| Drawers | Each employee has an own drawer. The daily report shows each drawer and every non-cash method per branch, and the owner can close an abandoned drawer. |
| Staff | One owner per clinic. Deactivated staff can be reactivated, and pending invitations can be revoked. Shared identities are never reset by a clinic. |
| Quotas | Sign-in and invitation limits count by client and by client with account, never by account alone. Production refuses to start without a declared trusted relay. |
| Doctor print | Prescriptions and receipts carry the clinic, branch and doctor details that the owner enters in settings. |

## Not in M1

Lab orders and results, family links, reminders, online booking, payment gateways, nurse entry of vitals, reading old visit revisions on screen, a second owner, and sharing prescriptions outside staff sessions. Real consent text, clinical catalogs and rules, hosting, retention, ingress and the restore drill need the owner decisions in [open questions](../../docs/open-questions.md) before any real record is entered. The attachment type check is a format check, not a virus scan.

## Recovery drill and deferred evidence

Operator recovery runs the local password command with scoped operator credential, a supplied owner UUID, and concealed stdin; it revokes current sessions. Do not expose this command through HTTP. Before backup stop writer API, jobs and SSE, verify the maintenance hold, export database plus referenced private blobs and manifest into the approved private destination. Restore only into an empty isolated target and new private directory, revalidate grants, scope, data/blob hashes and login. Resume service only after recovery is verified. Never publish backups or real fixture data with test artifacts.

T1-31 runs the clinic day through the real API on PGlite and checks translations. Playwright stays deferred, including keyboard and focus, print, clipboard, file picker, download and the browser clinic day. The coordinator records PostgreSQL 16 concurrency and restore evidence on the reviewed revision before closing M1. Every worker reports INSPECTED, CHANGED, VERIFIED with exit codes and the last ten lines, and UNSURE with deferred checks.
