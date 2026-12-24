# Lane B: reception and money

Read [README.md](README.md) first. Suggested branch: `task/design-reception`. Ports 3370 and 5370.

**Goal:** reception runs the day from one board: book, record arrival, bring in, collect the payment, and fill empty times from the waiting list.

## Files you own

- `apps/web/src/lanes/scheduling.tsx`, `lanes/billing.tsx` and their tests
- `apps/web/src/features/scheduling/reception.tsx`, `reschedule.tsx`, `phone-matches.tsx`, `waiting-room.tsx`, their tests, and the `reception/`, `reschedule/`, `phone-matches/` and `waiting-room/` folders beside them
- `apps/web/src/features/billing/**`, `features/cashbox/**`
- New: `apps/web/src/features/waitlist/**`, `features/previsit-desk/**`

## Packets, in order

### B1. The board (S6)
- `/reception/clinics/:id/appointments` shows `Board` with four columns: booked, arrived, in the room, done. Cancelled and no-show appointments go behind a "show" button with a count.
- `next` comes from `transitionDecision` in `@clinic-os/shared/appointments`, never from the column order alone. The booked column holds `booked` and `confirmed`.
- **The doctor ends the visit.** For reception, a card in the room has no "end" button, `next` is null, and a refused drop says that the doctor ends the visit.
- Undo: wait six seconds before sending, with "undo" in the `Toast`. Send at once when another card moves or the page is hidden or closed (`fetch` with `keepalive`). If the server refuses, put the card back and say why.
- Loads every page of the day with `getBranchDay` or `getClinicDay`. A clinic with more than 20 appointments must not lose any.
- Keep the doctor, branch and date filters, notes, the phone-match review above the board, and the confirmation before cancel. Cancel, no-show, change time and notes sit in the card's `Menu`.
- Accept: every move works by button, by keyboard and by dragging. Only the card's own button or handle is needed on a phone.

### B2. New booking (S7)
- A dialog: patient search with `Combobox` (or a new patient), service and doctor as `Choice`, then free times as buttons. A long doctor list may stay a `Select`.
- Keep the duplicate-patient warning and the conflict message when a time was just taken. The typed data stays after an error.
- Restyle `reschedule` and `phone-matches`.

### B3. Waiting room
- Same live stream and states. New look. It is a screen people read from a distance: large names, few words.

### B4. Payment when a visit ends (S9)
- A done card shows what is due and "collect payment", for roles with `billing:write` only. Read the ledger per finished patient, a few at a time. While it loads say "loading", never "paid".
- The payment dialog reuses the logic in `quick-pay.tsx`: request key, integer piastres, and the message when a payment is more than what is left. Method as `Choice`.
- Restyle quick pay, patient billing and cashbox. Keep every refund and void confirmation and the printed receipt.
- Roles without `billing:read` send no billing request.

### B5. Waiting list for staff
- New page `/reception/clinics/:clinicId/waitlist`, link order 4.5, group `"daily"`, permission `appointments:read` to see and `appointments:write` to change. The current waiting-room screen is named "قائمة الانتظار", so name this one "طلبات موعد أقرب".
- `GET`, `POST /v1/clinics/:clinicId/waitlist` and `POST /v1/clinics/:clinicId/waitlist/:entryId/cancel`. Schemas in `@clinic-os/shared/waitlist`. A range is at most 90 days (`WAITLIST_MAX_RANGE_DAYS`).
- Show the entry state and the last offer: time offered, when it ends, and whether the message was sent or failed. A failed message needs a clear next step: call the patient.
- Confirm before removing a patient from the list.

### B6. Pre-visit links and review
- From the card menu: `POST /v1/clinics/:clinicId/appointments/:appointmentId/previsit-form` (`appointments:write`) returns a token once. Show the link `/previsit#<token>` with "copy", its end time, and a warning that a new link stops the old one. Do not store or log it. Only a future booked or confirmed appointment can have a link, and a submitted form must be reviewed before a new one (409 in both cases).
- A small queue of submitted forms: `GET /v1/clinics/:clinicId/previsit-forms` (`patients:read`), then `POST /v1/clinics/:clinicId/previsit-forms/:formId/review` (`patients:write`).
- Reviewing shows the old and new value side by side. Only ticked fields are accepted. Nothing is ticked at first when it replaces an existing value.
- Medical answers are null for reception. Say that the doctor sees them.

## Stop and ask when
- Undo would need a new server request.
- Money, refund or cashbox rules would have to change.
- You need a change in `features/scheduling/api.ts`, `Board` or `navigation.ts`.
