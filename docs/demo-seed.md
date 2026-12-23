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

- `--data-dir` is required. Use a folder you own, never a shared or live database.
- The first run prints each account's email and generated password once. Passwords
  are not stored; if one is lost, reset it through the staff reset flow.
- A rerun against the same folder prints `already seeded` and changes nothing.
- Dates are relative to the run day in `Africa/Cairo`. Friday is skipped.

## Refusals (exit code 2)

The command refuses to run when `NODE_ENV=production`, when `CLINIC_DB_MODE` is not
`pglite`, when `CLINIC_DATABASE_URL` is set, when `--data-dir` looks like a URL, when
`CLINIC_ORIGIN` is not a local `http` origin, when the auth secret is shorter than
32 characters, or when the folder already holds any clinic or user the seed did not
create. A folder left half-seeded by a crash is also refused: delete it and rerun.

## Safety notes

- Phone numbers use the reserved-looking `+2010 0000 00NN` and `+2011 0000 00NN`
  series; emails use the `.invalid` domain; national IDs start with zeros.
- Reminders stay disabled and the post-run check fails if any outbound message exists.
- Past and same-day appointments are written through the appointment repository,
  because the booking service rejects past start times. Upcoming ones go through
  the appointment service (slots, create, transitions).
- History covers the last 35 days (about five weeks, Fridays skipped). Each visit,
  prescription, charge and payment is timed inside its appointment day in Cairo time.
  Each past day has one cashbox opened at 08:00 and closed at 18:00 with counted cash
  equal to expected cash; expenses sit at 16:00. Today's drawer stays open.
- Patients are registered 65 days back, before their first record.
- Diagnoses are free text: the ICD catalogue is not loaded in a fresh folder.
