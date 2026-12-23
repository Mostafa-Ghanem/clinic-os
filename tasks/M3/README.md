# M3 foundations: pre-visit form, waiting list, clinic numbers

Backend only. No screens: the UI is being redesigned. Built on branch
`task/m3-foundations` from `task/release-candidate` (b91c77c). Choices below
were made without the owner and can be changed.

## API

| Route | Who |
| --- | --- |
| `POST`, `GET /v1/clinics/:clinicId/appointments/:appointmentId/previsit-form` | issue: `appointments:write`; read: `patients:read` |
| `GET /v1/clinics/:clinicId/previsit-forms` | `patients:read` |
| `POST /v1/clinics/:clinicId/previsit-forms/:formId/review` | `patients:write` |
| `POST /v1/public/previsit/view`, `POST /v1/public/previsit` | link holder |
| `POST`, `GET /v1/clinics/:clinicId/waitlist`, `POST .../:entryId/cancel` | write: `appointments:write`; read: `appointments:read` |
| `POST /v1/public/waitlist/view`, `POST /v1/public/waitlist/respond` | link holder |
| `GET /v1/clinics/:clinicId/numbers?from&to&branchId` | `reports:read` (owner only, new) |

## Decisions

Patient links
- The token starts with the clinic id, so clinics without published online
  booking can use links. The secret part is still required inside that clinic.
- Tokens travel in request bodies. A screen should take them from the URL
  fragment. Public limit: 30 requests per 10 minutes per client. Body cap 16 KB.

Pre-visit form
- One use. Expires at the appointment start or after 7 days, whichever is first.
  A new link revokes the unused one; a submitted form blocks a new link until
  reviewed.
- Patients cannot change phone or national ID. Staff pick which demographic
  fields to copy to the file.
- Complaint, allergies, conditions and medicines are free text. They are never
  copied into the structured health records; a clinician enters those. Reading
  them needs `medical:read` and writes a medical access audit row.
- The view route returns the clinic name and appointment time only.

Waiting list
- Needs a service (it sets the slot length) and a patient with a phone number.
  Date range up to 90 days.
- A cancellation or reschedule (staff, patient link or failed deposit) offers the
  old time to the oldest matching entry. No-shows do not.
- An offer lasts 2 hours, ending at least 15 minutes before the slot. Slots less
  than 30 minutes away are not offered.
- An offer does not hold the slot. Reception or online booking can take it, and
  the late acceptance gets 409. Appointment exclusion constraints decide.
- Decline, expiry, a failed send or staff removal passes the slot on. The same
  person is not asked twice about the same time.
- Accepted bookings have source `online` and follow the clinic booking mode and
  deposit setting (`booked` when approval or a deposit is needed). A required
  deposit is requested in the same transaction, through the port online booking
  uses; if the request fails, nothing is booked. No patient manage link is
  created. Deposits are set per clinic; services have no deposit of their own.
- Sending uses the messaging channel port: clinic reminder channel, SMS fallback
  if enabled, 3 attempts, one idempotency key per offer. Phones that opted out of
  reminders are skipped. The text is fixed Arabic, not an editable template.
  Offers are not rows in `outbound_messages`. A STOP reply to an offer opts the
  phone out; delivery reports for offers change nothing.
- Offer texts count against the same clinic and system ceilings as booking
  codes. At a ceiling the offer waits (retried every 10 minutes) and may expire.
  Reminder and follow-up texts are not counted.
- A restore withdraws pending offers, requeues their patients and revokes open
  pre-visit links.
- Reception cannot link a phone match once the booking has a pre-visit form.
- Only the fake channels exist. The runtime sends every 60 seconds, and only when
  the synthetic booking runtime is configured, for its configured clinics. The
  link is `<trusted origin>/waitlist#<token>`; that page does not exist yet.

Clinic numbers
- Revenue is payments received minus refunds, each dated when recorded. Charges
  and expenses are not included.
- Attendance rate is attended / (attended + no-show). Cancelled and unmarked
  appointments are counted separately.
- A new patient is one created in the range. With a branch filter, it is the
  branch of their first non-cancelled appointment.
- Busy hours count non-cancelled appointments by Cairo weekday and hour.
- Range up to 366 days.

## Tests that need PostgreSQL 16

Skipped locally, run by the Clinic CI workflow:
`apps/api/src/modules/waitlist/races.test.ts` (two connections) and
`packages/db/test/backup-restore.test.ts` (includes the 0026 and 0027 tables).

## Quotas

The public link routes count one quota, per caller address. Nothing is keyed by
clinic, link or phone, so a stranger cannot spend a patient's or a clinic's
allowance. Callers behind one shared address (carrier NAT) share that counter.

## Still needed

- Screens for both public links and the staff views.
