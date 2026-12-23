# Local demo clinic seed

`apps/api/src/demo/seed.ts` fills a local PGlite folder with one synthetic clinic
(`demo-clinic-seed`) in Arabic: two branches, two doctors, reception, nurse and
accountant accounts, 40 patients, past, same-day and upcoming appointments in every
status, visits, prescriptions, charges (invoices), payments, a cashbox and an expense.

## Usage

```sh
CLINIC_AUTH_SECRET=<32+ chars, same value the local API uses> \
  pnpm --filter @clinic-os/api demo:seed -- --data-dir <local PGlite folder>
```

- Stop any API using the folder first: PGlite allows one process at a time.
- `--data-dir` is required. Use a folder you own, never a shared or live database.
- The first run prints each account's email and generated password once. Passwords
  are not stored; if one is lost, reset it through the staff reset flow.
- A rerun against the same folder prints `already seeded` and changes nothing.
- Dates are relative to the run day in `Africa/Cairo`. Friday is skipped.

## Refusals (exit code 2)

The command refuses to run when `NODE_ENV=production`, when `CLINIC_DB_MODE` is not
`pglite`, when `CLINIC_DATABASE_URL` is set, when `--data-dir` looks like a URL, when
`CLINIC_ORIGIN` is not a local `http` origin, when the auth secret is shorter than
32 characters, when the folder holds files that are not a database, or when it already
holds any table, clinic or user the seed did not create. The check runs before any
migration, so a refused database is left unchanged. A folder left half-seeded by a crash is also refused: delete it and rerun.

## Safety notes

- Phone numbers use the reserved-looking `+2010 0000 00NN` and `+2011 0000 00NN`
  series; emails use the `.invalid` domain; national IDs start with zeros.
- The booking page `/book/demo-clinic-seed` is published. Reminders stay disabled and the post-run check fails if any outbound message exists.
- Past and same-day appointments are written through the appointment repository,
  because the booking service rejects past start times. Upcoming ones go through
  the appointment service (slots, create, transitions).
- History covers the last 35 days (about five weeks, Fridays skipped). Each visit,
  prescription, charge and payment is timed inside its appointment day in Cairo time.
  Each past day has one cashbox opened at 08:00 and closed at 18:00 with counted cash
  equal to expected cash; expenses sit at 16:00. Today's drawer stays open.
- Patients are registered 65 days back, before their first record. A third have a
  recorded allergy, a third have none known, and the rest were never asked.
- Today's plan starts at 09:00. Records seeded earlier than that are stamped with the
  seed time, never a future one.
- Diagnoses are free text: the ICD catalogue is not loaded in a fresh folder.

## Local preview beside the usual servers

Use one shell session for all three commands, so they share the same values. Ports
3000 and 5173 stay free for the everyday servers.

```sh
export NODE_ENV=development CLINIC_DB_MODE=pglite
export PORT=3917 CLINIC_API_PORT=3917 CLINIC_WEB_PORT=5917
export CLINIC_ORIGIN=http://127.0.0.1:5917
export CLINIC_PGLITE_DIR="$LOCALAPPDATA/clinic-os-preview/pg"
export CLINIC_ATTACHMENT_ROOT="$LOCALAPPDATA/clinic-os-preview/files"
export CLINIC_BOOKING_ENABLED=true CLINIC_SYNTHETIC_MODE=true
key() { node -p 'crypto.randomBytes(32).toString("hex")'; }
export CLINIC_AUTH_SECRET=$(key) CLINIC_BOOKING_SECRET=$(key)
export CLINIC_BOOKING_OTP_SECRET=$(key) CLINIC_CALLBACK_SECRET=$(key)

mkdir -p "$CLINIC_PGLITE_DIR" "$CLINIC_ATTACHMENT_ROOT"
pnpm --filter @clinic-os/api demo:seed -- --data-dir "$CLINIC_PGLITE_DIR"
pnpm --filter @clinic-os/api dev &
pnpm --filter @clinic-os/web dev &
```

Open `http://127.0.0.1:5917/app`. Verification codes are generated but never delivered,
so public booking stops at code entry. The seed prints the sign-in list once; keep it.
To start again later, repeat the exports and the last two commands without the seed; the
new keys only sign everyone out. Delete the folder to start over.
