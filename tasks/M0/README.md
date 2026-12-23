# M0 execution runbook

M0 has 14 task families and 38 executable packets. Start each packet on its own worktree based on the current local `integration` branch. Use Node 24.x (24.19.0 on this workstation and in CI) and already installed pnpm 11.17.0. Workers prepare local changes. The coordinator publishes a clean public snapshot and owns Actions evidence. Local work uses no Docker or browser downloads. Verify free disk before installs and stop if it falls below 2 GB. Author, reviewer and additional reviewers count toward the three-worker limit.

## Direct Orca dispatch

Hermes verifies `orca status --json` and `orca agent installed --json` on the local host. Use the model and effort in the packet. Confirm effective model and effort from `orca orchestration worker-show` and the session start evidence on each model's first use. An unavailable model is a dispatch blocker for that packet. Other ready packets may run. Use installed Antigravity rather than launching Gemini CLI. The installed host inventory listed all three agent IDs when this runbook was written.

| Packet model | Orca agent | Model ID | Default review effort |
| --- | --- | --- | --- |
| luna | codex | `gpt-6-luna` | max |
| haiku | claude | `claude-haiku-5-5` | high |
| hydrogen | antigravity | `gemini-4-hydrogen` | high when requested by Hermes |

1. **G0** Read the packet, AGENTS.md, dependencies and referenced snippets. Match all 16 required packet keys and the literal allowlists. Packet assumptions come from the committed source, never chat history. Confirm dependencies merged and reserve all write paths plus the resource groups below. Check-only T0-02 reserves no paths. Save the dispatch base commit. Give the worker the packet text and relevant established excerpts in its Orca spec file, including AGENTS.md if the agent requires it. The installed CLI supports `orca orchestration task-create --task-title T0-XX --spec-file <path> --json`, then `orca orchestration worker-start --task <id> --worktree new-child --base-branch integration --name T0-XX --agent <id> --model <id> --effort <level> --setup skip --json`. The worker commits on the branch the assigned worktree is already on. The packet branch field is a label. Supply the correct bound Orca Run and caller options when needed. Use Orca inbox events, questions and worker_done reports.
2. **G1** In the completed worker checkout run `pnpm check-scope tasks/M0/<id>.yaml <dispatch-base-sha>` and `pnpm check-deps tasks/M0/<id>.yaml <dispatch-base-sha>` once both tools exist. Until then Hermes compares `git diff --name-status <base>` plus untracked files against the allowlist, and verifies manifests and any lockfile importer by hand. Treat setup's approved root dependency additions as T0-01 and their initial locked resolutions as T0-01a.
3. **G2** Run each acceptance command and capture the actual output. After T0-03a use `pnpm verify` from the root. It checks types, Biome, import boundaries, builds and tests serially, including coverage for shared code. Before that packet, use the checks provided by the packet. When the lock is unchanged, start new worktrees with `pnpm install --frozen-lockfile` as required. Only the active lockfile holder may update it by running `pnpm install --lockfile-only` followed by a frozen install. Test fixtures and caches stay inside the worktree or the test database.
4. **G3** Dispatch a fresh read-only reviewer from the packet's company-independent `reviewer` slot. Send the exact packet, diff, command results and worker report directly as the spec. Ask for PASS/FAIL evidence on scope, each contract, real tests, tenant boundaries, least-privilege roles, logs/secrets, i18n, piastre math, Cairo time and reference structure. Reviewer returns APPROVE or REQUEST_CHANGES with file/line evidence. Hermes applies a strong-model review to security, auth, money and tenancy, including the migrations, guard and service-price writes. Rerun G1–G3 for altered work. Luna implements at max. After a failed Luna attempt, Hermes escalates to Hydrogen for a scoped fix or splits the packet. Haiku and Hydrogen may retry once at the next supported effort if available. After a failed retry, Hermes decides whether to split or escalate to the owner. Use `--retry-of <dispatch_id>` with the same Orca task when reusing work.
5. **G4** Merge approved work into local `integration`. Run `pnpm verify --all` when available and record the commit and any deferred evidence. Isolate a regression to its local integration merge and have Hermes arrange a scoped fix. Store run notes using the Orca task record and, if needed, `tasks/runs/<id>.md` on the coordinator branch. Individual M1 packets may start with merged technical dependencies once Hermes reviews the code they imitate. Owner approval of the services reference remains required before M1 completion.

The retained helpers are `verify.ts`, `check-scope.ts` and `check-deps.ts`. Hermes owns DAG inspection, packet validation and review/dispatch composition directly.

## Dependency order and parallel slots

Each row of the table can run in parallel. Start **T0-01a and T0-02 immediately after T0-01 merges**. Every subsequent packet may start as soon as all its own `depends_on` entries are merged and it has a free slot and all path/resource reservations. Later table rows can overlap earlier ones when those conditions hold. T0-14f also waits for T1-04b, which composes the web lane slots, so it finishes during the M1 screen work. An occupied reviewer slot counts as a worker slot.

| Wave | Ready packets with disjoint write paths |
| --- | --- |
| 1 | T0-01 |
| 2 | T0-01a, T0-02 |
| 3 | T0-03, T0-05, T0-06, T0-12 |
| 4 | T0-03a, T0-06a, T0-09, T0-12a, T0-14a |
| 5 | T0-04, T0-07, T0-09a, T0-12b, T0-12d |
| 6 | T0-07a, T0-13 |
| 7 | T0-07b, T0-08, T0-13a |
| 8 | T0-10 |
| 9 | T0-10a, T0-10b |
| 10 | T0-10c, T0-14 |
| 11 | T0-10d, T0-10f, T0-11, T0-12c, T0-14b |
| 12 | T0-10e, T0-13c, T0-14c |
| 13 | T0-14d, T0-14e |
| 15 | T0-14f |

| Overlap or serial resource | Writers |
| --- | --- |
| Root `pnpm-lock.yaml` | T0-01a, T0-05, T0-06, T0-09, T0-10b, T0-12, T0-12a, T0-13, T0-13c. Acquire one lock slot and merge the result before the next lockfile writer starts. |
| DB migrations and journal | T0-06a → T0-07 → T0-07a → T0-07b → T0-10 → T0-10a → T0-14, numbered 0000–0006. The M1 migrations continue at 0007, see the [M1 plan](../M1/README.md). |
| Shared root indexes | No central shared index writer in M0. Use subpath exports. In later work reserve a shared index only for its writers. T0-05 base, T0-11 permissions and T0-14a contracts own separate source paths and can overlap when individually ready. |
| `apps/api/package.json` | T0-09 → T0-10b |
| `apps/api/src/app.ts` | T0-09a → T0-10c → T0-14d |
| `apps/api/src/index.ts` | T0-09a → T0-10f → T1-A5a → T1-A7 |
| `apps/api/src/modules/auth/routes.ts` | T0-10c → T0-10e → T1-A5a |
| `apps/web/package.json` | T0-12a → T0-13c |
| `apps/web/src/main.tsx` | T0-12a → T0-12b |
| `apps/web/src/router.tsx` | T0-12b → T0-12c → T0-13c → T1-04b |
| `apps/web/src/lanes/reference-services.tsx` | T0-14e → T0-14f |
| `packages/db/src/db.ts` | T0-06 → T0-10f |

## M0 phase gate and pending runs

Run `pnpm verify --all` locally. Keep eligible Playwright runs deferred until disk space is freed and the owner authorizes browser installation. M0 browser cases are Arabic RTL doctor, reception and 375px booking layouts, accessible keyboard/focus for the gallery (Dialog Escape and focus restore, Toast announcement, DatePicker keyboard selection), staff sign-in and clinic selection, and services create/edit/delete with focus and validation. The later M1 clinic-day flow and M2 booking flow also wait for the browser allocation. Build, Node SSR and Hono tests are local evidence for their respective layers.

PostgreSQL CI-only checks are the real non-owner login, production major-version parity and physical-connection isolation/cleanup, simultaneous invite acceptance, concurrent appointment exclusion, visit-version races, cashbox races, LISTEN/NOTIFY/SSE across connections/processes and pg-boss claim, retry and scheduling. Only the M0 tests are expected at the M0 gate. The T0-04 author inspects the workflow locally. After publishing the reviewed snapshot, the coordinator runs the required check on a standard free runner and records the successful Actions URL and tested SHA. Run it on the final M0 revision and confirm the PostgreSQL 16 tests executed. Worker packets never push.

For an owner review, run `pnpm test packages/db/test/bootstrap.test.ts packages/db/test/services.test.ts`. Check the negative control in disposable PGlite and compare A-only rows with the visible cross-tenant rows when the probe disables RLS. The expected leak is part of a passing negative-control test. Never edit production SQL for the probe. Review the reference repo, service, routes and web flow while M1 proceeds. Record signoff before closing M1.

For the local demo use the same loopback host on both ports. Configure a generated `CLINIC_AUTH_SECRET` and optional 32+ character `CLINIC_BOOTSTRAP_TOKEN` privately in the API process, then run `pnpm --filter @clinic-os/api dev` and `pnpm --filter @clinic-os/web dev` in separate terminals. With a synthetic password of at least 12 characters, register a synthetic owner once via POST to `http://127.0.0.1:3000/v1/auth/register-owner` using Content-Type application/json, Origin `http://127.0.0.1:5173` and X-Clinic-Bootstrap from that local configuration. Use `name` مالك تجريبي, `clinicName` عيادة تجريبية, `clinicSlug` demo-a and a synthetic password. To construct the fixture email, join owner-a and example.test with String.fromCharCode(64). At `/app` sign in as that owner, choose the demo clinic and open the services page. Clinic A and B isolation requires separate test identities and the automated gate above. UI acceptance pending Playwright is separate from the manual owner review.
