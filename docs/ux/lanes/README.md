# Three lanes for the screen packets

Base: branch `task/design-foundation` (D1 to D4). Three workers can run at the same time. No file belongs to two lanes.

| Lane | Brief | Screens |
| --- | --- | --- |
| A, doctor and patient | [lane-a-doctor.md](lane-a-doctor.md) | S1 to S5, patient list, consents, attachments, pre-visit answers in the patient page |
| B, reception and money | [lane-b-reception.md](lane-b-reception.md) | S6, S7, S9, waiting list for staff, pre-visit links and review |
| C, owner and public | [lane-c-owner-public.md](lane-c-owner-public.md) | S8, S10, clinic numbers, owner registration, public pre-visit form, public waiting-list answer |

Start all three from the merged foundation. Merge order does not matter for conflicts. Two features need two lanes: pre-visit forms (B issues the link, C shows the form, A shows the answers) and the waiting list (B adds the patient, C shows the offer). Each half works alone; test the join after both merge.

## Read first

1. `AGENTS.md`, then `docs/ux/plan.md` (tokens, decisions, checks).
2. `docs/ux/prototype.html` in a browser. It is the approved look.
3. The component gallery at `/dev/ui` on the development server. Source: `apps/web/src/routes/ui-gallery.tsx`.

## What the foundation gives you

- **Tokens as Tailwind classes:** `bg-page`, `bg-surface`, `bg-sunken`, `text-ink`, `text-muted`, `border-line`, `border-field`, `bg-pri`, `text-on-pri`, `bg-pri-soft`, `text-warn` on `bg-warn-soft`, `text-danger` on `bg-danger-soft`, `bg-danger-solid`, `text-ok` on `bg-ok-soft`, `shadow-lift`. The one layout change is the `wide:` variant at 900px.
- **Components** in `@clinic-os/ui/*`: `controls` (Button with `size="big"` or `"icon"`, Input, TextArea, Select), `choice`, `combobox`, `tag` (Tag, AllergyAlert), `states` (EmptyState, ErrorState, Loading), `timeline`, `board` (Board, BoardCard), `overlays` (Dialog, Toast with an action, Menu), `data`, `icons`.
- **Text:** `LocalDate` and `Code` in `apps/web/src/lib/text.tsx`. Dates are never put inside `Code` or `dir="ltr"`.
- **Frame:** `Shell` has `layout="page"` for a redesigned screen. The default, `"panel"`, is the old white panel. Change it in your own route file when you move a screen. The page owns its single `h1`.
- **Navigation:** return links from `laneNav` in your route file. `group: "daily"` puts a link in the bar, `"manage"` puts it on the sections page only. The phone bar shows the first four daily links by `order`.
- **Requests:** `features/scheduling/api.ts` holds the shared appointment requests.

## Frozen files

No lane edits these. If you need a change, stop and ask Hermes.

- `packages/**`, `apps/api/**`, `scripts/**`, `docs/**`, the root files and the lockfile
- In `apps/web`: `index.html`, `csp.ts`, `vite.config.ts`, `package.json`
- In `apps/web/src`: `styles.css`, `theme.ts`, `theme.test.ts`, `fonts/**`, `main.tsx`, `router.tsx`, `navigation.ts`, `locale.ts`, `locale.test.tsx`, `test-app.tsx`, `lib/**`, `routes/**`, `features/scheduling/api.ts`, `features/confirm-cancel.tsx`, `features/services/api.ts`

`packages/i18n` is frozen too. Put new words in your feature's own `ar.json` and `en.json`, both files in the same commit.

## Contracts between lanes

Another lane imports these. Keep the names, props and behavior.

| Owner | Contract | Used by |
| --- | --- | --- |
| A | `PatientFileLayout` props in `features/patients/file.tsx`, `AllergyBanner` props in `features/patients/health.tsx` | B |
| A | `features/patients/api.ts` exports, `features/patients/form.tsx` exports | B, C |
| A | Existing keys in `features/scheduling/calendar/*.json`. Adding keys is fine | B |
| B | `PatientBilling` props in `features/billing/page.tsx` | Patient file tab |
| B and C | The pre-visit link is `/previsit#<token>` | B copies it, C reads it |
| C | The waiting-list link is `/waitlist#<token>`. The API already sends this address | API |

## Rules for every packet

- UI only. No API, database or permission change. The server stays the judge: a hidden button is not a permission check, and a refused request must show why.
- Keep every existing confirmation before cancel, refund, void, sign and revoke. Keep all six allergy states with words.
- Owner's decisions: doctors do not see payments. The doctor ends the visit and reception collects the payment. The medicine list stays marked as a sample.
- Do not weaken a test to pass it. When markup moves, assert the same fact in the new markup.
- Keep each packet near five files and 300 lines. Split a larger one and commit each part. One commit per working step.
- Synthetic data only. Do not print seeded passwords in a report.

## Checks for every packet

1. `pnpm lint`, `pnpm typecheck`, `pnpm --filter @clinic-os/web build`, and `pnpm exec vitest run apps/web/src --maxWorkers=1`. Before the last push, `pnpm verify --all`.
2. Real browser at 390 and 1440, Arabic and English, light and dark, with demo seed data (`docs/demo-seed.md`) in a temporary folder.
   - No sideways scrolling, no text under 4.5:1, controls at least 44px high, one `h1`, no script errors.
   - The main task once with the keyboard alone. Focus stays visible and is not lost after a move.
   - Empty, loading, error and no-permission states seen, not only written.
3. The steps for the main task are no more than in the prototype.

Report `INSPECTED`, `CHANGED`, `VERIFIED` with exit codes, and `UNSURE`.

## Machine limits

- Ports: A uses 3360 and 5360, B uses 3370 and 5370, C uses 3380 and 5380. Never touch 3000, 5173, 3917 or 5917.
- Check free disk space first and stop below 2 GB. One test worker. PGlite allows one process per data folder. Do not run the full test suite in two lanes at the same moment: database suites crashed here when several ran together.
- Delete your temporary folder and stop your own servers at the end.

## After all three merge

One small packet removes the legacy color mapping, `.old-layout` and `.old-rows` from `styles.css`, and the `"panel"` layout from `shell.tsx`. Check first that `slate-`, `sky-`, `amber-`, `red-` and `emerald-` no longer appear in `apps/web/src`.
