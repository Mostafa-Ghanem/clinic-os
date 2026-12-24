# Plan: moving clinic-os to the new design

Status on 2026-12-24: the owner approved the look. Repairs R1 to R7 are on `main` (3ec244f). The foundation D1 to D4 is on `task/design-foundation`. The screens are split into three lanes in [lanes/README.md](lanes/README.md). Finding numbers (F1 to F21) refer to `audit.html`, which describes the older code.

## Order in one view

1. **Repair (R1 to R7).** Done on `main`.
2. **Foundation (D1 to D4).** Done on `task/design-foundation`.
3. **Screens (S1 to S10) and the screens the backend is waiting for (N1 to N4).** Three lanes at the same time.
4. **New backend (B1 to B6).** Each one improves a screen that already works without it.
5. **Cleanup.** Remove the old layout and its color mapping after the lanes merge.

Every packet stays within the repo limit of five written files and about 300 authored lines. Where a packet is marked "split", cut it before dispatch.

## Owner's decisions

- The look is approved.
- Doctors do not see payments. The owner role keeps both views.
- The doctor ends the visit and reception collects the payment. Reception may also end a visit for the doctor, after a confirmation that names the patient and the doctor. The server records who ended it, in what role and when.
- The medicine list stays marked as a sample until the clinic supplies an approved one.

## What changed since the audit

Checked against `main` at 3ec244f.

| Finding | State |
| --- | --- |
| F1 to F7, F12 | Fixed on `main`: patient links, public times, services request, prescription link and print, confirmation before cancel, allergy banner, booking settings, message text |
| F8, F9, F19 | Fixed by D4: one main heading, one set of sections, sign-in and account pages |
| F11, F14 | Language and Arabic dates fixed on `main`. D3 adds `LocalDate` and `Code` |
| F13 | Fixed on `main`: a visit belongs to today's appointment and is ended from the visit. The side-by-side page is still S3 |
| F18, F20 | Fixed by D1 and D2 in shared components. Hand-made fields and links on old screens follow with each screen |
| F3, F21 | The services form is in settings. The long settings page is still S8 |
| F10, F15, F16, F17 | Open: S1, S2, S6, S7, S9, S10 |

## Design tokens

Values are taken from the prototype. They live in `apps/web/src/styles.css` as CSS variables and are exposed through the Tailwind 4 `@theme` block. Paper always prints with the light values. Until every screen has moved, the old Tailwind color names point to these tokens, so old screens stay readable in both themes.

| Token | Light | Dark | Use |
| --- | --- | --- | --- |
| `page` | `#eff3f3` | `#0d1618` | Page |
| `surface` | `#ffffff` | `#152225` | Cards, fields |
| `sunken` | `#e4eaea` | `#0a1113` | Board columns, quiet tags |
| `ink` / `muted` | `#12272c` / `#44575c` | `#e7efef` / `#a9babd` | Text, secondary text |
| `line` / `field` | `#ccd6d7` / `#77898d` | `#2c3d41` / `#74898e` | Dividers, field borders |
| `pri` / `pri-soft` | `#0b5a66` / `#d8e9eb` | `#7fc7d1` / `#17393f` | Main action, selection |
| `warn` / `warn-soft` | `#6f4300` / `#fbe9c6` | `#f5cc80` / `#3b2c0d` | Waiting, money due, missing data |
| `danger-solid` | `#a81f1a` | `#ffb4ab` | Allergy and destructive actions only |
| `ok` / `ok-soft` | `#1a5736` / `#d9efe0` | `#a0dcb8` / `#163722` | Paid, saved |

- **Font:** IBM Plex Sans Arabic, weights 400 and 600, served by the app (four WOFF2 files, about 128 KB in total, SIL Open Font License). It covers Arabic and Latin, so mixed lines match.
- **Type:** 14 secondary, 16 body, 20 section, 24 phone title, 28 page title, 30 next patient. Line height 1.65 for text, 1.35 for headings. No letter spacing, italics or justified text in Arabic.
- **Spacing:** 4, 8, 12, 16, 20, 28, 44. **Corners:** 8 controls, 12 cards.
- **Controls:** 44px minimum height, 52px for the one main action. Focus outline 3px.
- **Motion:** 150 to 240ms, only when something moves or opens. Off with reduced motion.
- **Width:** content up to 1320px instead of 832px. One layout change, at 900px.

## Shared components

All are in `packages/ui`, except the last two rows. The gallery is at `/dev/ui` on the development server and is not part of the built app.

| Component | Notes |
| --- | --- |
| `Button`, `Input`, `TextArea`, `Select`, `Dialog`, `Menu` | Restyled or new. `Button` has `size="big"` for the one main action |
| `Toast` | May carry one action, such as "undo" |
| `Tag`, `AllergyAlert` | The alert has six states and always says something |
| `EmptyState`, `ErrorState`, `Loading` | What happened, plus one next action |
| `Choice`, `Combobox` | Buttons for short lists, search for long ones |
| `Timeline`, `Board`, `BoardCard` | Patient history and reception. The board works with buttons, keyboard, mouse and touch |
| `LocalDate`, `Code` | `apps/web/src/lib/text.tsx` |
| App bar, phone bar, account menu, sections page | `apps/web/src/shell.tsx`, `staff-bar.tsx`, `hub.tsx`. Search joins them in S10 |

## Packets

Size: S is one or two files, M is three to five.

### Foundation (done)

| ID | Packet | Fixes |
| --- | --- | --- |
| D1 | Tokens, font files, light and dark, base styles | |
| D2 | Shared components restyled, and the new ones above | F18, F20 |
| D3 | `LocalDate` and `Code`. The language setting was already on `main` | F11, F14 |
| D4 | App bar, bottom bar, account menu, sections page, one main heading per page, sign-in, clinic choice, invitation and password pages | F8, F9, F19 |

### Screens (UI only, using requests that exist today)

| ID | Packet | Needs | Fixes | Size |
| --- | --- | --- | --- | --- |
| S1 | Patient page: fixed header with alerts, internal code removed | D4, R7 | F6, F15 | M |
| S2 | Patient page: one history, built from the existing separate requests | S1 | F15 | M |
| S3 | Current visit beside the history, tied to the appointment | S2 | F13 | M, split |
| S4 | Prescription inside the visit | S3, R5 | F4 | M |
| S5 | Doctor "My day" with "bring patient in" | S1, S3 | F1, F6 | M |
| S6 | Reception board: columns, buttons, undo by waiting before sending | D4, R6 | F5, F10 | M, split |
| S7 | Board drag and keyboard movement; new booking dialog | S6 | F10 | M, split |
| S8 | Settings, services form, booking settings, staff, hours | D4, R3, R4 | F3, F7, F21 | M, split by page |
| S9 | Payment when a visit ends; quick pay, billing and cashbox restyle | S6, R3 | F16 | M, split |
| S10 | Public booking and manage page; Ctrl+K for patients and medicines | D4, R2 | F17 | Two packets |

### Screens for backend work that has no page yet

| ID | Packet | Lane |
| --- | --- | --- |
| N1 | Pre-visit forms: reception issues the link and reviews, the patient fills it in, the doctor reads it | B, C, A |
| N2 | Waiting list: staff list, and the patient's answer page | B, C |
| N3 | Clinic numbers for the owner | C |
| N4 | Owner registration with a setup code | C |

Lane A takes S1 to S5. Lane B takes S6, S7 and S9. Lane C takes S8 and S10.

### New backend

| ID | Packet | Improves | Without it |
| --- | --- | --- | --- |
| B1 | Record the arrival time on the appointment (migration) | S5, S6 | Waiting time stays approximate |
| B2 | Payment state in the day's appointment list | S6, S9 | One extra request per finished patient |
| B3 | One request for the combined patient history, filtered by permission | S2 | Slower page for patients with many visits |
| B4 | Invoice search | S10 | Ctrl+K finds patients and medicines only |
| B5 | A link per booking so the patient can return to it | S10 | The manage page is lost after a reload |
| B6 | AI summary and voice notes | S3, S5 | Stays marked "coming later". Needs its own privacy and cost decision |

B1 to B4 touch tenant data. Each needs the row-level security and isolation tests required by `AGENTS.md`, and a strong review. A true "undo" on the server would also be new backend. The plan avoids it by waiting six seconds before sending. If the browser closes in that time, the change is not saved, so S6 must warn or send on close.

## Checks for every screen packet

- Real browser at 390 and 1440, Arabic and English, light and dark.
- No text under 4.5:1, no sideways scrolling, buttons at least 44px high.
- The main task done once with the keyboard alone.
- Empty, loading and error states seen, not only written.
- The number of steps is no higher than in the prototype.

## Still open for the owner

1. Who supplies the approved medicine list? The allergy block is only as good as that list. The current one has three made-up medicines.
2. Should staff land on their daily page after sign-in instead of the sections page? S5 and S6 make that useful. Until then the sections page is the first page.
