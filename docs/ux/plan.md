# Plan: moving clinic-os to the new design

Status: proposal. Nothing here has been implemented. It starts only after the owner approves the look in `prototype.html`. Finding numbers (F1 to F21) refer to `audit.html`.

## Order in one view

1. **Repair (R1 to R7).** Fix what is broken today. No design approval needed for these.
2. **Foundation (D1 to D4).** Tokens, components, one language setting, one navigation.
3. **Screens (S1 to S10).** Move real screens one at a time.
4. **New backend (B1 to B6).** Each one improves a screen that already works without it.

Every packet stays within the repo limit of five written files and about 300 authored lines. Where a packet is marked "split", cut it before dispatch.

## Design tokens

Values are taken from the prototype. Put them in `apps/web/src/styles.css` as CSS variables and expose them through the Tailwind 4 `@theme` block.

| Token | Light | Dark | Use |
| --- | --- | --- | --- |
| `bg` | `#eff3f3` | `#0d1618` | Page |
| `surface` | `#ffffff` | `#152225` | Cards, fields |
| `sunken` | `#e4eaea` | `#0a1113` | Board columns, quiet tags |
| `ink` / `ink2` | `#12272c` / `#44575c` | `#e7efef` / `#a9babd` | Text, secondary text |
| `line` / `field` | `#ccd6d7` / `#77898d` | `#2c3d41` / `#74898e` | Dividers, field borders |
| `pri` / `pri-soft` | `#0b5a66` / `#d8e9eb` | `#7fc7d1` / `#17393f` | Main action, selection |
| `amb` / `amb-bg` | `#6f4300` / `#fbe9c6` | `#f5cc80` / `#3b2c0d` | Waiting, money due, missing data |
| `red-solid` | `#a81f1a` | `#ffb4ab` | Allergy and destructive actions only |
| `grn` / `grn-bg` | `#1a5736` / `#d9efe0` | `#a0dcb8` / `#163722` | Paid, saved |

- **Font:** IBM Plex Sans Arabic, weights 400 and 600, served by the app (four WOFF2 files, about 128 KB in total, SIL Open Font License). It covers Arabic and Latin, so mixed lines match.
- **Type:** 14 secondary, 16 body, 20 section, 24 phone title, 28 page title, 30 next patient. Line height 1.65 for text, 1.35 for headings. No letter spacing, italics or justified text in Arabic.
- **Spacing:** 4, 8, 12, 16, 20, 28, 44. **Corners:** 8 controls, 12 cards.
- **Controls:** 44px minimum height, 52px for the one main action. Focus outline 3px.
- **Motion:** 150 to 240ms, only when something moves or opens. Off with reduced motion.
- **Width:** content up to 1320px instead of 832px. One layout change, at 900px.

## Shared components

Extend `packages/ui`, which already has Button, Input, Select, DatePicker, DataTable, Dialog and Toast.

| Component | Work |
| --- | --- |
| Button, Input, Select, Dialog, Toast | Restyle with tokens. Toast gains an "undo" action |
| `AppBar`, `TabBar` | New: daily sections, search, language, theme, account menu |
| `Tag`, `AllergyAlert` | New: quiet, waiting, paid, danger. The allergy alert has three states: recorded, none known, not recorded |
| `EmptyState`, `ErrorState`, `Loading` | New: what happened, plus one next action |
| `Choice` | New: buttons instead of long dropdowns (times, doctors, payment method) |
| `Combobox` | New: used by medicine search and Ctrl+K |
| `Timeline`, `Board`, `BoardCard` | New: patient page and reception |
| `LocalDate`, `Code` | New: correct Arabic dates, left-to-right codes and phone numbers |

## Packets

Size: S is one or two files, M is three to five.

### Repair (can start now, all independent)

| ID | Packet | Fixes | Type | Size |
| --- | --- | --- | --- | --- |
| R1 | Correct the patient links in doctor home, doctor day and reception. Add an Arabic "not found" page | F1 | UI | M |
| R2 | Send only accepted fields to the public times check, with a test | F2 | UI | S |
| R3 | Pass the services module to `createApp` in `apps/api/src/index.ts`, with a test that the running server answers | F3 | Server wiring | S |
| R4 | Give the booking settings route the selected clinic. Repair the damaged Arabic in `templates/ar.json` | F7, F12 | UI | S |
| R5 | Link visit to prescription to print | F4 | UI | S |
| R6 | Ask before cancelling an appointment. Name buttons as actions | F5 | UI | S |
| R7 | Show allergies on the patient summary and doctor home | F6 | UI | M |

R3 also needs the existing service form placed in Settings. That is S8 below. Until then services can be added only through the API.

### Foundation

| ID | Packet | Needs | Fixes | Size |
| --- | --- | --- | --- | --- |
| D1 | Tokens, font files, light and dark, base styles | Approval | | M |
| D2 | Restyle the existing `packages/ui` components; add Tag, states, Choice | D1 | F18, F20 | M, split |
| D3 | One language setting for all sections; `LocalDate` and `Code` | none | F11, F14 | M, split |
| D4 | App bar, bottom bar and account menu; one main heading per page; sign-in page | D2, D3 | F8, F9, F19 | M, split |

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

S1 to S5 (patient and doctor) and S6 to S7 (reception) can run side by side after D4.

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

## Decisions for the owner

1. **Is the look approved?** D1 waits for this. The repairs do not.
2. **Should an ordinary doctor see payments in the patient file?** Today only the owner role has both medical and payment access. I recommend leaving it that way and hiding the filter for doctors.
3. **May reception end a visit, or only the doctor?** The prototype allows both, as the server does now. I recommend the doctor ends it and reception only collects payment.
4. **Who supplies the approved medicine list?** The allergy block is only as good as that list. The current one has three made-up medicines.
