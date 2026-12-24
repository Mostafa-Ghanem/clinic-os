# Lane C: owner and public pages

Read [README.md](README.md) first. Suggested branch: `task/design-owner-public`. Ports 3380 and 5380.

**Goal:** the owner sets up and follows the clinic. The patient books, answers and changes an appointment on a phone without help.

## Files you own

- `apps/web/src/lanes/administration.tsx`, its test, `lanes/public.tsx`, `lanes/reference-services.tsx`
- `apps/web/src/features/administration/**`, `features/booking-settings/**`, `features/audit/**`, `features/booking/**`, `features/account/**`, `features/not-found/**`, `features/services/form.tsx` with its tests and words
- The frame: `apps/web/src/shell.tsx`, `staff-bar.tsx`, `hub.tsx`, `clinic-session.tsx`, `clinic-choice.ts`, `shell.test.tsx`, `clinic-session.test.tsx`, `links.test.tsx`
- `apps/web/src/booking-settings.test.tsx`, `settings-services.test.tsx`
- New: `apps/web/src/features/numbers/**`, `features/search/**`, `features/previsit-form/**`, `features/waitlist-offer/**`, `features/register/**`

`features/audit/page.tsx` also renders the patient's access history inside lane A's page. Keep its props.

## Packets, in order

### C1. Public booking (S10, first half)
- `/book/:slug`: one question at a time on a phone, services and times as buttons, a summary before confirming. The clinic name is the `h1`.
- Keep the phone code step, the "code is wrong" message, the deposit text and the manage page's confirmation before cancel.
- The manage page is still lost after a reload (B5 in the plan). Tell the patient to keep the booking code.

### C2. Settings (S8, one commit per page)
- Clinic settings: branches, rooms, doctors and services in separate sections with a page index, not one page of 4,500px.
- Then staff, working hours, booking settings with message templates, and the audit log. Keep every permission rule and confirmation.

### C3. Clinic numbers
- New page `/app/clinics/:clinicId/numbers`, group `"manage"`, icon `chart`, permission `reports:read` (owner only today).
- `GET /v1/clinics/:clinicId/numbers?from&to&branchId`. Schemas in `@clinic-os/shared/numbers`. At most 366 days, both days included, Cairo dates.
- Start with this month and "previous month" as `Choice`. Show net revenue with collected and refunded, attendance rate, new patients, busy hours.
- `rateBasisPoints` is hundredths of a percent and may be null: say "not enough data". Show "not marked" appointments beside the rate, because they are not in it. Net revenue may be negative.
- Busy hours need a table that a screen reader can read. Color alone is not enough. Weekday 1 is Monday; an Egyptian week starts on Saturday.

### C4. Owner registration
- New public page `/staff/register` in `lanes/administration.tsx`, with `Shell section="account" layout="page"`.
- `POST /v1/auth/register-owner` with the setup code in the header `x-clinic-bootstrap`. Body: `name`, `email`, `password` (12 to 128), `clinicName`, `clinicSlug` (3 to 63, small Latin letters, digits and single dashes). One code makes one owner.
- Ask for the code in a password-type field. Never put it in the address, storage or a log. Clear code and password after every attempt.
- Suggest the short name only from Latin text. Show the booking address it gives, left to right.
- Nothing links to this page from the public. Mention it on the sign-in page only if the owner asks. After success, go to sign-in.

### C5. Public pre-visit form
- New page `/previsit` in `lanes/public.tsx`. The token is in the fragment: read it once, then remove it from the address, as `consumeFragment` does in `features/account/pages.tsx`. Accept only `patientLinkTokenSchema`.
- `POST /v1/public/previsit/view` with the token gives the clinic name and time. `POST /v1/public/previsit` sends the answers once. Schemas in `@clinic-os/shared/previsit`.
- One short page: details, then the reason for the visit, allergies, conditions, medicines. Only the reason is required. Say who will read it, and that it is not for emergencies.
- An invalid, used or expired link gives one clear message and does not say which. Typed answers stay after a network error. After a reload the patient must open the link from the message again, so warn before leaving with unsent answers.
- To test before lane B merges, issue a link with the staff request above in a script against your own demo folder.

### C6. Public waiting-list answer
- New page `/waitlist` in `lanes/public.tsx`. Same fragment rule with `waitlistTokenSchema`.
- `POST /v1/public/waitlist/view` gives clinic, time and end time. `POST /v1/public/waitlist/respond` with `accept` or `decline`.
- Opening the page must not accept anything. Two buttons, the time in large text, and when the offer ends. If the time was taken meanwhile (409), say so kindly and that the request stays on the list.
- After accepting, show the booking code and say whether a deposit is due, exactly as the response states it.

### C7. Search with Ctrl+K (S10, second half)
- A button in the app bar and the Ctrl+K shortcut open a dialog with an always-open `Combobox`: sections, patients (`patients:read`), medicines (`medical:read`, `GET /v1/clinics/:clinicId/drugs`).
- Wait briefly while typing, drop old answers, and send no request the role may not make. Medicines keep the sample-list notice.
- Invoices cannot be searched yet (B4). Do not show an empty invoice group.
- The bar already holds up to seven tabs. Check 900, 1024 and 1200px as well as 390 and 1440.

## Stop and ask when
- A public page would need to store a token or patient data in the browser.
- The content policy (`csp.ts`) would have to change.
- A change in the frame would alter what lanes A or B rely on: `Shell` props, `ClinicSession` props, `NavigationContext`.
